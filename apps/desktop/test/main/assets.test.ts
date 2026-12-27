import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleAssetRequest } from '../../src/main/assets/assetProtocol';
import { assetThumbUrl, assetUrl, folderFileUrl, folderThumbUrl } from '../../src/main/assets/urls';
import { createAppContext } from '../../src/main/appContext';
import { MemoryEventSink } from '../../src/main/events';
import { silentLogger } from '../../src/main/logger';
import { createTestWorkspace, makeBmp24, makeJpeg, makePng, sleep } from '../helpers/workspace';

describe('素材库 AssetStore', () => {
  it('按内容寻址入库、去重并返回能力 URL', async () => {
    const ws = createTestWorkspace();
    try {
      const png = await makePng(120, 80);
      const first = await ws.ctx.assets.ingestBytes(png, { sourceKind: 'upload', originalName: 'C:\\Users\\me\\图片\\测试.png' });
      expect(first.id).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(first.mime).toBe('image/png');
      expect(first.width).toBe(120);
      expect(first.height).toBe(80);
      expect(first.originalName).toBe('测试.png');
      expect(first.url).toBe(assetUrl(first.id));
      expect(first.thumbUrl).toBe(assetThumbUrl(first.id));
      // 同内容再次入库复用记录
      const second = await ws.ctx.assets.ingestBytes(png, { sourceKind: 'generated' });
      expect(second.id).toBe(first.id);
      expect(ws.ctx.assets.allRows()).toHaveLength(1);
      // 文件落盘在 assets/sha256/ab/cd/<hash>.png
      const hash = first.id.slice('sha256:'.length);
      const expectedPath = path.join(ws.dataDir, 'assets', 'sha256', hash.slice(0, 2), hash.slice(2, 4), `${hash}.png`);
      expect(existsSync(expectedPath)).toBe(true);
      expect(readFileSync(expectedPath).equals(png)).toBe(true);
    } finally {
      ws.cleanup();
    }
  });

  it('拒绝非图片、伪造图片与空内容', async () => {
    const ws = createTestWorkspace();
    try {
      await expect(ws.ctx.assets.ingestBytes(Buffer.from('hello world'), { sourceKind: 'upload' })).rejects.toMatchObject({ code: 'asset_invalid' });
      const jpeg = await makeJpeg();
      const truncated = jpeg.subarray(0, 20);
      await expect(ws.ctx.assets.ingestBytes(truncated, { sourceKind: 'upload' })).rejects.toMatchObject({ code: 'asset_invalid' });
      await expect(ws.ctx.assets.ingestBytes(Buffer.alloc(0), { sourceKind: 'upload' })).rejects.toMatchObject({ code: 'asset_invalid' });
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      await expect(ws.ctx.assets.ingestBytes(svg, { sourceKind: 'upload' })).rejects.toMatchObject({ code: 'asset_invalid' });
    } finally {
      ws.cleanup();
    }
  });

  it('BMP 转码为 PNG 入库并保留尺寸', async () => {
    const ws = createTestWorkspace();
    try {
      const record = await ws.ctx.assets.ingestBytes(makeBmp24(6, 4), { sourceKind: 'upload', originalName: 'old.bmp' });
      expect(record.mime).toBe('image/png');
      expect(record.width).toBe(6);
      expect(record.height).toBe(4);
      const bytes = await ws.ctx.assets.readBytes(record.id);
      expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    } finally {
      ws.cleanup();
    }
  });

  it('非法 assetId 不会解析到任意路径', async () => {
    const ws = createTestWorkspace();
    try {
      expect(() => ws.ctx.assets.resolvePath('..\\..\\config.json')).toThrowError(/无效的素材/);
      expect(() => ws.ctx.assets.resolvePath('sha256:deadbeef')).toThrowError(/无效的素材/);
      expect(() => ws.ctx.assets.resolvePath('sha256:' + 'a'.repeat(64))).toThrowError(/素材不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('importFile 与 exportSave 复制字节', async () => {
    const ws = createTestWorkspace();
    try {
      const src = path.join(ws.dir, 'photo.jpg');
      writeFileSync(src, await makeJpeg(90, 50));
      const record = await ws.ctx.assets.importFile(src, 'upload');
      expect(record).toMatchObject({ mime: 'image/jpeg', width: 90, height: 50, originalName: 'photo.jpg' });
      const dest = path.join(ws.dir, 'exported.jpg');
      const saved = await ws.ctx.assets.exportSave(record.id, dest);
      expect(saved.bytes).toBe(readFileSync(src).length);
      expect(readFileSync(dest).equals(readFileSync(src))).toBe(true);
      await expect(ws.ctx.assets.importFile(path.join(ws.dir, 'nope.jpg'))).rejects.toMatchObject({ code: 'import_not_found' });
    } finally {
      ws.cleanup();
    }
  });

  it('GC 只清理无引用且超过保留期的素材', async () => {
    let clock = Date.parse('2026-12-01T00:00:00.000Z');
    const ws = createTestWorkspace({ now: () => new Date(clock) });
    try {
      const { assets, projects } = ws.ctx;
      const referenced = await assets.ingestBytes(await makePng(10, 10), { sourceKind: 'upload' });
      const oldOrphan = await assets.ingestBytes(await makePng(11, 11), { sourceKind: 'upload' });
      const freshOrphan = await assets.ingestBytes(await makePng(12, 12), { sourceKind: 'upload' });

      const project = projects.create('GC 项目');
      projects.save({
        id: project.id,
        document: {
          ...project.document,
          nodes: [{ id: 'n_img', type: 'image', x: 0, y: 0, width: 320, height: 320, data: { assetId: referenced.id, origin: 'generated', versions: [], currentVersion: 0 } }]
        },
        baseRevision: 1
      });

      clock += 2 * 24 * 60 * 60 * 1000; // 两天后：oldOrphan 超过 1 天保留期，freshOrphan 变为 2 天前
      const second = await assets.ingestBytes(await makePng(13, 13), { sourceKind: 'upload' });
      clock += 2 * 24 * 60 * 60 * 1000; // 四天后：freshOrphan 与 second 都超过保留期，referenced 仍被引用
      ws.ctx.config.update({ retentionDays: 1 });
      const result = await ws.ctx.gc();
      expect(result.keptReferenced).toBe(1);
      expect(result.deletedAssets).toBe(3);
      expect(assets.get(referenced.id)).not.toBeNull();
      expect(assets.get(oldOrphan.id)).toBeNull();
      expect(assets.get(freshOrphan.id)).toBeNull();
      expect(assets.get(second.id)).toBeNull();
      expect(result.freedBytes).toBeGreaterThan(0);
    } finally {
      ws.cleanup();
    }
  });
});

describe('asset:// 协议处理', () => {
  it('按 assetId 返回原图与缩略图，拒绝未知路由', async () => {
    const ws = createTestWorkspace();
    try {
      const record = await ws.ctx.assets.ingestBytes(await makePng(300, 200), { sourceKind: 'upload' });
      const deps = { assets: ws.ctx.assets, thumbs: ws.ctx.thumbs, folders: ws.ctx.folders };
      const original = await handleAssetRequest(deps, record.url);
      expect(original.status).toBe(200);
      expect(original.headers.get('content-type')).toBe('image/png');
      expect(new Uint8Array(await original.arrayBuffer()).byteLength).toBe(record.bytes);

      const thumb = await handleAssetRequest(deps, `asset://local/thumb/${encodeURIComponent(record.id)}?s=128`);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get('content-type')).toBe('image/jpeg');
      const thumbBytes = Buffer.from(await thumb.arrayBuffer());
      expect(thumbBytes.subarray(0, 2).toString('hex')).toBe('ffd8');
      // 缩略图被缓存到 thumbs/asset 下
      const hash = record.id.slice('sha256:'.length);
      expect(existsSync(path.join(ws.dataDir, 'thumbs', 'asset', hash.slice(0, 2), `${hash}_128.jpg`))).toBe(true);

      expect((await handleAssetRequest(deps, 'asset://local/asset/..%2F..%2Fworkspace.db')).status).toBe(404);
      expect((await handleAssetRequest(deps, 'asset://local/file/C:/Windows/win.ini')).status).toBe(404);
      expect((await handleAssetRequest(deps, 'asset://local/asset/sha256%3A' + 'b'.repeat(64))).status).toBe(404);
    } finally {
      ws.cleanup();
    }
  });

  it('只服务已注册文件夹内已索引的图片', async () => {
    const ws = createTestWorkspace();
    try {
      const root = path.join(ws.dir, 'photos');
      mkdirSync(root, { recursive: true });
      writeFileSync(path.join(root, 'a.png'), await makePng(64, 64));
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const page = ws.ctx.folders.entries({ folderId: folder.id });
      const entry = page.items[0]!;
      const deps = { assets: ws.ctx.assets, thumbs: ws.ctx.thumbs, folders: ws.ctx.folders };

      const file = await handleAssetRequest(deps, folderFileUrl(folder.id, entry.relPath, entry.mtimeMs));
      expect(file.status).toBe(200);
      expect(file.headers.get('content-type')).toBe('image/png');

      const thumb = await handleAssetRequest(deps, folderThumbUrl(folder.id, entry.relPath, entry.mtimeMs));
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get('content-type')).toBe('image/jpeg');

      // 未索引的路径（逃逸尝试）被拒绝
      const escape = await handleAssetRequest(deps, `asset://local/folder-file/${folder.id}/..%2F..%2Fsecret.png`);
      expect([404, 403].includes(escape.status)).toBe(true);
      const unknown = await handleAssetRequest(deps, `asset://local/folder-file/${folder.id}/not-indexed.png`);
      expect([404, 403].includes(unknown.status)).toBe(true);
    } finally {
      ws.cleanup();
    }
  });
});

describe('ConfigStore 与 SecretStore', () => {
  it('配置规范化并持久化；损坏配置回退默认值', async () => {
    const ws = createTestWorkspace();
    try {
      const updated = ws.ctx.config.update({
        theme: 'dark',
        concurrency: 99,
        retentionDays: -5,
        outputDir: '  C:\\Users\\me\\Pictures\\Canvas  ',
        leftPanelWidth: 9999,
        inspectorWidth: 10,
        lastGeneration: { providerId: 'p1', model: 'm1', size: '512x512', n: 3 }
      });
      expect(updated.theme).toBe('dark');
      expect(updated.concurrency).toBe(6);
      expect(updated.retentionDays).toBe(0);
      expect(updated.outputDir).toBe('C:\\Users\\me\\Pictures\\Canvas');
      expect(updated.leftPanelWidth).toBe(640);
      expect(updated.inspectorWidth).toBe(260);
      expect(updated.lastGeneration.model).toBe('m1');
      writeFileSync(ws.ctx.paths.configPath, '{broken json');
      const { ConfigStore } = await import('../../src/main/settings/configStore');
      const reloaded = new ConfigStore(ws.ctx.paths.configPath);
      expect(reloaded.get().theme).toBe('system');
      expect(reloaded.get().window).toEqual({ width: 1440, height: 900 });
    } finally {
      ws.cleanup();
    }
  });

  it('SecretStore 加密保存，密文文件不出现明文', async () => {
    const ws = createTestWorkspace();
    try {
      ws.ctx.secrets.set('provider:p1', 'sk-plain-secret-value');
      expect(ws.ctx.secrets.get('provider:p1')).toBe('sk-plain-secret-value');
      const raw = readFileSync(path.join(ws.dataDir, 'secrets', 'secrets.json'), 'utf8');
      expect(raw).not.toContain('sk-plain-secret-value');
      ws.ctx.secrets.delete('provider:p1');
      expect(ws.ctx.secrets.get('provider:p1')).toBeNull();
      await sleep(1);
    } finally {
      ws.cleanup();
    }
  });

  it('createAppContext 在数据目录初始化 SQLite 与目录结构', () => {
    const ws = createTestWorkspace();
    try {
      for (const dir of ['assets', 'thumbs', 'handoff', 'logs', 'secrets']) {
        expect(existsSync(path.join(ws.dataDir, dir))).toBe(true);
      }
      expect(existsSync(path.join(ws.dataDir, 'workspace.db'))).toBe(true);
      // 同一数据目录可被重新打开（例如应用重启）
      const events = new MemoryEventSink();
      const reopened = createAppContext({ dataDir: ws.dataDir, configDir: ws.configDir, events, logger: silentLogger, watchFolders: false, watchPhotocraft: false });
      expect(reopened.projects.list()).toEqual([]);
      reopened.dispose();
    } finally {
      ws.cleanup();
    }
  });
});
