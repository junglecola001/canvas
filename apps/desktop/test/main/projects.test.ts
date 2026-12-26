import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type ImageNode, type ProjectDocument } from '@canvas/canvas-core';
import { strFromU8, unzipSync } from 'fflate';
import { createTestWorkspace, makePng } from '../helpers/workspace';

function docWithImage(assetId: string, folderId = 'fld_secret'): ProjectDocument {
  const doc = createEmptyDocument('导出测试', { id: 'prj_export' });
  const image: ImageNode = {
    id: 'n_img_1',
    type: 'image',
    x: 0,
    y: 0,
    width: 320,
    height: 320,
    data: { assetId, origin: 'generated', versions: [], currentVersion: 0 }
  };
  doc.nodes = [
    image,
    { id: 'n_prompt_1', type: 'prompt', x: 0, y: 400, width: 300, height: 180, data: { text: '测试', origin: { kind: 'pack', packId: 'builtin.studio', promptId: 'window-portrait' } } },
    { id: 'n_folder_1', type: 'folder-ref', x: 0, y: 600, width: 340, height: 360, data: { folderId, selectedPaths: ['secret/private-photo.jpg'], recursive: true } }
  ];
  doc.edges = [
    { id: 'e_1', kind: 'prompt', from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'n_prompt_1', port: 'prompt' } }
  ];
  doc.edges = [];
  return doc;
}

describe('ProjectService', () => {
  it('创建、保存（revision 单调递增）、读取与重命名', () => {
    const ws = createTestWorkspace();
    try {
      const { projects } = ws.ctx;
      const created = projects.create('春季人像探索');
      expect(created.revision).toBe(1);
      expect(created.document.name).toBe('春季人像探索');

      const doc = { ...created.document, nodes: [{ id: 'n_prompt_1', type: 'prompt' as const, x: 10, y: 20, width: 300, height: 180, data: { text: '窗边人像' } }] };
      const saved = projects.save({ id: created.id, document: doc, baseRevision: 1 });
      expect(saved.revision).toBe(2);
      expect(saved.backupCreated).toBe(true); // 首次保存自动建立备份

      const loaded = projects.get(created.id);
      expect(loaded.revision).toBe(2);
      expect(loaded.document.nodes).toHaveLength(1);
      expect(loaded.updatedAt).toBe(saved.updatedAt);

      const renamed = projects.rename(created.id, '新名字');
      expect(renamed.name).toBe('新名字');
      expect(renamed.document.name).toBe('新名字');
      expect(renamed.revision).toBe(3);

      expect(projects.list()).toHaveLength(1);
      expect(projects.list()[0]).toMatchObject({ id: created.id, name: '新名字', nodeCount: 1 });
    } finally {
      ws.cleanup();
    }
  });

  it('拒绝旧 revision 覆盖新 revision', () => {
    const ws = createTestWorkspace();
    try {
      const { projects } = ws.ctx;
      const created = projects.create('冲突测试');
      const saved = projects.save({ id: created.id, document: created.document, baseRevision: 1 });
      expect(saved.revision).toBe(2);
      expect(() => projects.save({ id: created.id, document: created.document, baseRevision: 1 })).toThrowError(/其他位置被更新/);
      try {
        projects.save({ id: created.id, document: created.document, baseRevision: 1 });
      } catch (error) {
        expect((error as { code?: string }).code).toBe('revision_conflict');
      }
      expect(projects.get(created.id).revision).toBe(2);
    } finally {
      ws.cleanup();
    }
  });

  it('拒绝非法文档与 id 不匹配', () => {
    const ws = createTestWorkspace();
    try {
      const { projects } = ws.ctx;
      const created = projects.create('校验');
      const bad = { ...created.document, nodes: [{ id: 'x', type: 'image', x: 0, y: 0, width: 320, height: 320, data: { assetId: null, origin: 'upload', versions: [], currentVersion: 0 } }] };
      expect(() => projects.save({ id: created.id, document: bad as never, baseRevision: 1 })).toThrowError(/文档校验失败/);
      expect(() => projects.save({ id: 'other', document: created.document, baseRevision: 1 })).toThrowError(/不匹配/);
    } finally {
      ws.cleanup();
    }
  });

  it('备份轮转最多保留 5 份，并可从备份恢复', () => {
    let clock = Date.parse('2026-12-26T00:00:00.000Z');
    const ws = createTestWorkspace({ now: () => new Date((clock += 11 * 60 * 1000)) });
    try {
      const { projects } = ws.ctx;
      const created = projects.create('备份测试');
      let document = created.document;
      let revision = created.revision;
      for (let i = 1; i <= 7; i += 1) {
        document = {
          ...document,
          nodes: [{ id: `n_prompt_${i}`, type: 'prompt', x: i, y: i, width: 300, height: 180, data: { text: `第 ${i} 版` } }]
        };
        const result = projects.save({ id: created.id, document, baseRevision: revision });
        revision = result.revision;
        expect(result.backupCreated).toBe(true); // 每次间隔 11 分钟，都会触发备份
      }
      const backups = projects.backups(created.id);
      expect(backups).toHaveLength(5);
      expect(backups[0]?.nodeCount).toBe(1);
      const restored = projects.restoreBackup(backups[backups.length - 1]!.id);
      expect(restored.document.nodes[0]).toMatchObject({ id: 'n_prompt_3', data: { text: '第 3 版' } });
      expect(restored.revision).toBe(revision + 1);

      const manual = projects.backupNow(created.id);
      expect(manual[0]?.reason).toBe('manual');
      expect(manual).toHaveLength(5);
    } finally {
      ws.cleanup();
    }
  });

  it('删除项目：仅删项目或同时删除专属素材', async () => {
    const ws = createTestWorkspace();
    try {
      const { projects, assets } = ws.ctx;
      const asset = await assets.ingestBytes(await makePng(), { sourceKind: 'upload', originalName: 'a.png' });
      const created = projects.create('删除测试');
      const document = { ...created.document, nodes: docWithImage(asset.id).nodes };
      projects.save({ id: created.id, document, baseRevision: 1 });
      // 另一项目也引用同一素材时不应被删除
      const other = projects.create('另一个项目');
      projects.save({ id: other.id, document: { ...other.document, nodes: docWithImage(asset.id).nodes }, baseRevision: 1 });
      await projects.delete({ id: created.id, deleteExclusiveAssets: true });
      expect(assets.get(asset.id)).not.toBeNull();

      // 删除第二个项目后，素材再无引用 → 同时删除
      await projects.delete({ id: other.id, deleteExclusiveAssets: true });
      expect(assets.get(asset.id)).toBeNull();
      expect(() => projects.get(other.id)).toThrowError(/不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('导出项目包：不包含密钥与外部文件夹信息；可导入到新工作区', async () => {
    const source = createTestWorkspace();
    const target = createTestWorkspace();
    try {
      const asset = await source.ctx.assets.ingestBytes(await makePng(40, 30), { sourceKind: 'generated', originalName: 'gen.png' });
      source.ctx.secrets.set('provider:prov_secret', 'sk-super-secret-key-123456');
      // 添加一个带密钥的渠道，确认导出包不含密钥
      source.ctx.providers.save({ name: '带密钥渠道', baseUrl: 'https://example.com/v1', apiKey: 'sk-super-secret-key-123456', models: ['m1'], capabilities: { supportsEdit: false, maxReferenceImages: 0, sizes: ['1024x1024'], qualities: [], maxImagesPerRequest: 1 } });
      const created = source.ctx.projects.create('可导出的项目');
      const doc = { ...docWithImage(asset.id, 'fld_secret_id'), id: created.id, name: created.name };
      source.ctx.projects.save({ id: created.id, document: doc, baseRevision: 1 });

      const dest = path.join(source.dir, 'export.canvas.zip');
      const exported = await source.ctx.projects.exportPackage({ projectId: created.id, destPath: dest });
      expect(exported.assetCount).toBe(1);
      const raw = readFileSync(dest);
      expect(raw.includes(Buffer.from('sk-super-secret-key-123456'))).toBe(false);
      expect(raw.includes(Buffer.from('fld_secret_id'))).toBe(false);

      const zip = unzipSync(new Uint8Array(raw));
      expect(Object.keys(zip)).toEqual(expect.arrayContaining(['manifest.json', 'project.json']));
      const manifest = JSON.parse(strFromU8(zip['manifest.json'] as Uint8Array));
      expect(manifest.format).toBe('canvas.project-package');
      expect(manifest.externalFolders).toEqual([{ nodeId: 'n_folder_1', needsAuthorization: true }]);
      expect(manifest.promptPacks.map((p: { id: string }) => p.id)).toContain('builtin.studio');
      const exportedDoc = JSON.parse(strFromU8(zip['project.json'] as Uint8Array));
      const folderNode = exportedDoc.nodes.find((n: { id: string }) => n.id === 'n_folder_1');
      expect(folderNode.data.folderId).toBe('external_1');
      expect(folderNode.data.selectedPaths).toEqual([]);

      const imported = await target.ctx.projects.importPackage({ path: dest });
      expect(imported.importedAssets).toBe(1);
      expect(imported.missingAssets).toBe(0);
      expect(imported.project.id).not.toBe(created.id);
      const imageNode = imported.project.document.nodes.find((n) => n.id === 'n_img_1');
      expect(imageNode?.type === 'image' && imageNode.data.assetId).toBe(asset.id);
      expect(target.ctx.assets.get(asset.id)).not.toBeNull();
      // 再导入一次：名称自动加后缀
      const second = await target.ctx.projects.importPackage({ path: dest });
      expect(second.project.name).toContain('导入');
    } finally {
      source.cleanup();
      target.cleanup();
    }
  });

  it('导入损坏的项目包给出可理解的错误', async () => {
    const ws = createTestWorkspace();
    try {
      const badFile = path.join(ws.dir, 'bad.canvas.zip');
      const { writeFileSync } = await import('node:fs');
      writeFileSync(badFile, 'not a zip');
      await expect(ws.ctx.projects.importPackage({ path: badFile })).rejects.toMatchObject({ code: 'package_invalid' });
      await expect(ws.ctx.projects.importPackage({ path: path.join(ws.dir, 'missing.zip') })).rejects.toMatchObject({ code: 'package_not_found' });
    } finally {
      ws.cleanup();
    }
  });
});
