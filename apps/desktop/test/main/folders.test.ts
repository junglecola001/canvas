import { mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EV } from '../../src/shared/api';
import { assertSafeRelPath, isPathInside, resolveFolderFilePath } from '../../src/main/folders/pathSafety';
import { createTestWorkspace, makeJpeg, makePng, waitUntil } from '../helpers/workspace';

async function setupFolder(ws: ReturnType<typeof createTestWorkspace>) {
  const root = path.join(ws.dir, 'photos');
  const sub = path.join(root, 'sub');
  mkdirSync(sub, { recursive: true });
  writeFileSync(path.join(root, 'a.png'), await makePng(64, 32));
  writeFileSync(path.join(root, 'b.jpg'), await makeJpeg(90, 60));
  writeFileSync(path.join(root, 'broken.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 1, 2, 3]));
  writeFileSync(path.join(root, 'notes.txt'), 'not an image');
  writeFileSync(path.join(root, '~$draft.docx'), 'temp');
  writeFileSync(path.join(root, '.hidden.png'), await makePng(10, 10));
  writeFileSync(path.join(root, 'photo.tmp'), 'temp');
  writeFileSync(path.join(sub, 'nested.png'), await makePng(30, 30));
  return { root, sub };
}

describe('FolderService 扫描与索引', () => {
  it('只索引受支持图片：忽略隐藏/临时/非图片，坏图记录原因，默认不递归', async () => {
    const ws = createTestWorkspace();
    try {
      const { root } = await setupFolder(ws);
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      expect(folder.status).toBe('available');
      expect(folder.name).toBe('photos');
      const page = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 });
      const byPath = new Map(page.items.map((item) => [item.relPath, item]));
      expect([...byPath.keys()].sort()).toEqual(['a.png', 'b.jpg', 'broken.png']);
      expect(byPath.get('a.png')).toMatchObject({ status: 'ok', width: 64, height: 32, format: 'png' });
      expect(byPath.get('a.png')?.thumbUrl).toContain('asset://local/folder-thumb/');
      expect(byPath.get('b.jpg')).toMatchObject({ status: 'ok', width: 90, height: 60, format: 'jpeg' });
      expect(byPath.get('broken.png')).toMatchObject({ status: 'decode_failed' });
      expect(byPath.get('broken.png')?.thumbUrl).toBeNull();
      expect(page.total).toBe(3);

      // 开启递归后子目录图片进入索引
      ws.ctx.folders.update({ folderId: folder.id, recursive: true });
      await ws.ctx.folders.waitForIdle();
      await ws.ctx.folders.rescan(folder.id);
      await ws.ctx.folders.waitForIdle();
      const after = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 });
      expect(after.items.map((item) => item.relPath)).toContain('sub/nested.png');
      expect(ws.ctx.folders.getFolder(folder.id).recursive).toBe(true);

      // 重复添加同一目录（大小写/路径不同）复用同一条记录
      const again = await ws.ctx.folders.add({ path: root.toUpperCase() });
      expect(again.id).toBe(folder.id);
      expect(ws.ctx.folders.listFolders()).toHaveLength(1);
    } finally {
      ws.cleanup();
    }
  });

  it('按目录导航：返回直接子文件夹与当前层图片（类似 Windows 资源管理器）', async () => {
    const ws = createTestWorkspace();
    try {
      const { root, sub } = await setupFolder(ws);
      mkdirSync(path.join(sub, 'deep'), { recursive: true });
      writeFileSync(path.join(sub, 'deep', 'deep.png'), await makePng(12, 12));
      const folder = await ws.ctx.folders.addAndScan({ path: root, recursive: true });

      // 根目录：只返回根目录直接图片，并列出直接子文件夹
      const rootPage = ws.ctx.folders.entries({ folderId: folder.id, dir: '' });
      expect(rootPage.dir).toBe('');
      expect(rootPage.items.map((item) => item.relPath).sort()).toEqual(['a.png', 'b.jpg', 'broken.png']);
      expect(rootPage.directories).toEqual([{ relPath: 'sub', name: 'sub', imageCount: 2 }]);

      // 子文件夹：只返回该层直接图片，并列出更深一层子文件夹
      const subPage = ws.ctx.folders.entries({ folderId: folder.id, dir: 'sub' });
      expect(subPage.dir).toBe('sub');
      expect(subPage.items.map((item) => item.relPath)).toEqual(['sub/nested.png']);
      expect(subPage.directories).toEqual([{ relPath: 'sub/deep', name: 'deep', imageCount: 1 }]);

      const deepPage = ws.ctx.folders.entries({ folderId: folder.id, dir: 'sub/deep' });
      expect(deepPage.items.map((item) => item.relPath)).toEqual(['sub/deep/deep.png']);
      expect(deepPage.directories).toEqual([]);

      // 搜索限定在子目录子树内
      const subSearch = ws.ctx.folders.entries({ folderId: folder.id, dir: 'sub', query: 'deep' });
      expect(subSearch.items.map((item) => item.relPath)).toEqual(['sub/deep/deep.png']);

      // 未传 dir 时保持旧的扁平行为（兼容已有调用）
      const flat = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 });
      expect(flat.items.map((item) => item.relPath)).toContain('sub/nested.png');
      expect(flat.directories.map((item) => item.relPath)).toEqual(['sub']);
    } finally {
      ws.cleanup();
    }
  });

  it('分页与按文件名搜索', async () => {
    const ws = createTestWorkspace();
    try {
      const { root } = await setupFolder(ws);
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const first = ws.ctx.folders.entries({ folderId: folder.id, page: 1, pageSize: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.total).toBe(3);
      const second = ws.ctx.folders.entries({ folderId: folder.id, page: 2, pageSize: 2 });
      expect(second.items).toHaveLength(1);
      expect(second.items.map((i) => i.relPath)).not.toEqual(first.items.map((i) => i.relPath));
      const search = ws.ctx.folders.entries({ folderId: folder.id, query: 'B.J' , pageSize: 100 });
      expect(search.items.map((i) => i.relPath)).toEqual(['b.jpg']);
      // LIKE 特殊字符按字面匹配
      expect(ws.ctx.folders.entries({ folderId: folder.id, query: '%', pageSize: 100 }).items).toHaveLength(0);
    } finally {
      ws.cleanup();
    }
  });

  it('删除文件后标记 missing；重新放入后恢复；resolveFile 拒绝失效文件', async () => {
    const ws = createTestWorkspace();
    try {
      const { root } = await setupFolder(ws);
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const resolved = await ws.ctx.folders.resolveFile(folder.id, 'a.png');
      expect(resolved.width).toBe(64);
      expect(resolved.absolutePath.toLowerCase().endsWith('a.png')).toBe(true);
      await expect(ws.ctx.folders.resolveFile(folder.id, 'broken.png')).rejects.toMatchObject({ code: 'folder_file_invalid' });
      await expect(ws.ctx.folders.resolveFile(folder.id, 'notes.txt')).rejects.toMatchObject({ code: 'folder_file_missing' });

      const original = path.join(ws.dir, 'a-backup.png');
      renameSync(path.join(root, 'a.png'), original);
      await ws.ctx.folders.rescan(folder.id);
      const missingPage = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 });
      const missingEntry = missingPage.items.find((item) => item.relPath === 'a.png');
      expect(missingEntry?.status).toBe('missing');
      expect(missingEntry?.thumbUrl).toBeNull();
      expect(ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 }).folder.missingCount).toBe(1);
      await expect(ws.ctx.folders.resolveFile(folder.id, 'a.png')).rejects.toMatchObject({ code: 'folder_file_invalid' });

      // 放回同名有效图片 → 恢复
      writeFileSync(path.join(root, 'a.png'), await makePng(48, 48));
      await ws.ctx.folders.rescan(folder.id);
      const restored = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 }).items.find((item) => item.relPath === 'a.png');
      expect(restored).toMatchObject({ status: 'ok', width: 48, height: 48 });
      expect((await ws.ctx.folders.resolveFile(folder.id, 'a.png')).width).toBe(48);
    } finally {
      ws.cleanup();
    }
  });

  it('文件夹不可用时保留条目并给出明确错误；移除文件夹清理索引', async () => {
    const ws = createTestWorkspace();
    try {
      const { root } = await setupFolder(ws);
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const moved = path.join(ws.dir, 'photos-moved');
      renameSync(root, moved);
      expect(ws.ctx.folders.getFolder(folder.id).status).toBe('unavailable');
      await expect(ws.ctx.folders.resolveFile(folder.id, 'a.png')).rejects.toMatchObject({ code: 'folder_unavailable' });
      // 条目仍在
      expect(ws.ctx.folders.entries({ folderId: folder.id }).total).toBe(3);
      ws.ctx.folders.remove(folder.id);
      expect(ws.ctx.folders.listFolders()).toHaveLength(0);
      expect(() => ws.ctx.folders.entries({ folderId: folder.id })).toThrowError(/不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('文件监听：新增文件自动进入索引并发出事件', async () => {
    const ws = createTestWorkspace({ watchFolders: true });
    try {
      const root = path.join(ws.dir, 'watched');
      mkdirSync(root, { recursive: true });
      writeFileSync(path.join(root, 'one.png'), await makePng(20, 20));
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      // 等待 chokidar 就绪，并等就绪触发的对账扫描结束，确保后续变化全部走监听路径
      await waitUntil(() => ws.ctx.folders.isWatcherReady(folder.id), 10_000);
      await ws.ctx.folders.waitForIdle();
      writeFileSync(path.join(root, 'two.png'), await makePng(40, 30));
      const event = await ws.events.waitFor(EV.foldersChanged, (payload) => payload.folderId === folder.id && payload.added >= 1 && payload.reason === 'watch', 10_000);
      expect(event.reason).toBe('watch');
      await ws.ctx.folders.waitForIdle();
      const items = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 }).items;
      expect(items.map((item) => item.relPath).sort()).toEqual(['one.png', 'two.png']);
      expect(items.find((item) => item.relPath === 'two.png')).toMatchObject({ width: 40, height: 30, status: 'ok' });

      // 删除文件 → 标记 missing
      unlinkSync(path.join(root, 'one.png'));
      const removedEvent = await ws.events.waitFor(EV.foldersChanged, (payload) => payload.folderId === folder.id && payload.removed >= 1 && payload.reason === 'watch', 10_000);
      expect(removedEvent.reason).toBe('watch');
      expect(ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 }).items.find((item) => item.relPath === 'one.png')?.status).toBe('missing');
    } finally {
      ws.cleanup();
    }
  }, 30_000);
});

describe('文件夹路径安全', () => {
  it('assertSafeRelPath 拒绝绝对路径、盘符、..、保留名与非法字符', () => {
    expect(assertSafeRelPath('looks/coat-01.jpg')).toBe('looks/coat-01.jpg');
    expect(assertSafeRelPath('looks\\coat-01.jpg')).toBe('looks/coat-01.jpg');
    for (const bad of ['', '../secret.png', 'a/../../b.png', '/etc/passwd', 'C:\\Windows\\win.ini', 'c:/x.png', 'a/b:c.png', 'con.png', 'name.', 'name ', 'a//b.png', 'a\u0000b.png', 'a?.png']) {
      expect(() => assertSafeRelPath(bad), bad).toThrowError();
    }
  });

  it('resolveFolderFilePath 拒绝链接/联接点逃逸到根目录之外', async () => {
    const ws = createTestWorkspace();
    try {
      const root = path.join(ws.dir, 'root');
      const outside = path.join(ws.dir, 'outside');
      mkdirSync(root, { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(outside, 'leak.png'), await makePng(10, 10));
      writeFileSync(path.join(root, 'inside.png'), await makePng(10, 10));
      let linked = false;
      try {
        symlinkSync(outside, path.join(root, 'link'), 'junction');
        linked = true;
      } catch {
        // 某些环境不允许创建联接点，跳过逃逸断言
      }
      const resolved = await resolveFolderFilePath(root, 'inside.png');
      expect(resolved.absolutePath.toLowerCase().endsWith('inside.png')).toBe(true);
      await expect(resolveFolderFilePath(root, '..\\outside\\leak.png')).rejects.toMatchObject({ code: 'path_forbidden' });
      if (linked) {
        await expect(resolveFolderFilePath(root, 'link/leak.png')).rejects.toMatchObject({ code: 'path_forbidden' });
      }
      expect(isPathInside(root, path.join(root, 'inside.png'))).toBe(true);
      expect(isPathInside(root, path.join(outside, 'leak.png'))).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  it('扫描器不会跟随目录联接点索引外部文件', async () => {
    const ws = createTestWorkspace();
    try {
      const root = path.join(ws.dir, 'root2');
      const outside = path.join(ws.dir, 'outside2');
      mkdirSync(root, { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(outside, 'leak.png'), await makePng(10, 10));
      writeFileSync(path.join(root, 'own.png'), await makePng(10, 10));
      try {
        symlinkSync(outside, path.join(root, 'linked'), 'junction');
      } catch {
        return;
      }
      const folder = await ws.ctx.folders.addAndScan({ path: root, recursive: true });
      const items = ws.ctx.folders.entries({ folderId: folder.id, pageSize: 100 }).items;
      expect(items.map((item) => item.relPath)).toEqual(['own.png']);
    } finally {
      ws.cleanup();
    }
  });
});
