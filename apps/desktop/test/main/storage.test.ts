import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestWorkspace, makePng } from '../helpers/workspace';

describe('存储清理与空间优化', () => {
  it('清理孤立缩略图、临时文件、孤立素材文件、非活动 handoff 目录、旧日志与迁移备份', async () => {
    const ws = createTestWorkspace();
    try {
      const { ctx } = ws;
      const record = await ctx.assets.ingestBytes(await makePng(32, 32), { sourceKind: 'upload' });
      const hash = record.id.slice('sha256:'.length);

      // 合法缩略图（应保留）
      const validThumbDir = path.join(ws.dataDir, 'thumbs', 'asset', hash.slice(0, 2));
      mkdirSync(validThumbDir, { recursive: true });
      const validThumb = path.join(validThumbDir, `${hash}_256.jpg`);
      writeFileSync(validThumb, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      // 孤立缩略图（应删除）
      const orphanThumb = path.join(ws.dataDir, 'thumbs', 'asset', 'aa', `${'a'.repeat(64)}_256.jpg`);
      mkdirSync(path.dirname(orphanThumb), { recursive: true });
      writeFileSync(orphanThumb, Buffer.alloc(128, 1));
      // 孤立文件夹缩略图（应删除）
      const orphanFolderThumb = path.join(ws.dataDir, 'thumbs', 'folder', 'bb', `${'b'.repeat(40)}_256.jpg`);
      mkdirSync(path.dirname(orphanFolderThumb), { recursive: true });
      writeFileSync(orphanFolderThumb, Buffer.alloc(256, 2));
      // 临时文件与孤立素材文件（应删除）
      writeFileSync(path.join(ws.dataDir, 'assets', 'tmp', 'stale.tmp'), Buffer.alloc(64, 3));
      const orphanAsset = path.join(ws.dataDir, 'assets', 'sha256', 'cc', 'dd', `${'c'.repeat(64)}.png`);
      mkdirSync(path.dirname(orphanAsset), { recursive: true });
      writeFileSync(orphanAsset, Buffer.alloc(512, 4));
      // 非活动 handoff 会话目录（应删除）
      const inactiveSession = path.join(ws.dataDir, 'handoff', 'sessions', 'eds_orphan');
      mkdirSync(path.join(inactiveSession, 'outbox'), { recursive: true });
      writeFileSync(path.join(inactiveSession, 'source.png'), Buffer.alloc(1024, 5));
      // 旧日志轮转与迁移备份（应删除）
      writeFileSync(path.join(ws.dataDir, 'logs', 'canvas.log'), 'current\n');
      writeFileSync(path.join(ws.dataDir, 'logs', 'canvas.log.1'), 'prev\n');
      writeFileSync(path.join(ws.dataDir, 'logs', 'canvas.log.2'), 'old\n');
      writeFileSync(path.join(ws.dataDir, 'logs', 'canvas.log.7'), 'older\n');
      writeFileSync(path.join(ws.dataDir, 'workspace.db.bak'), 'bak');
      writeFileSync(path.join(ws.dataDir, 'workspace.db.bak.1'), 'bak1');

      const result = await ctx.gc();
      expect(result.deletedThumbs).toBeGreaterThanOrEqual(2);
      expect(result.deletedTempFiles).toBeGreaterThanOrEqual(1);
      expect(result.deletedHandoffDirs).toBeGreaterThanOrEqual(1);
      expect(result.deletedLogs).toBeGreaterThanOrEqual(2);
      expect(result.cleanupFreedBytes).toBeGreaterThan(0);

      expect(existsSync(validThumb)).toBe(true);
      expect(existsSync(orphanThumb)).toBe(false);
      expect(existsSync(orphanFolderThumb)).toBe(false);
      expect(existsSync(path.join(ws.dataDir, 'assets', 'tmp', 'stale.tmp'))).toBe(false);
      expect(existsSync(orphanAsset)).toBe(false);
      expect(existsSync(inactiveSession)).toBe(false);
      expect(existsSync(path.join(ws.dataDir, 'logs', 'canvas.log'))).toBe(true);
      expect(existsSync(path.join(ws.dataDir, 'logs', 'canvas.log.1'))).toBe(true);
      expect(existsSync(path.join(ws.dataDir, 'logs', 'canvas.log.2'))).toBe(false);
      expect(existsSync(path.join(ws.dataDir, 'logs', 'canvas.log.7'))).toBe(false);
      expect(existsSync(path.join(ws.dataDir, 'workspace.db.bak'))).toBe(false);
      expect(existsSync(path.join(ws.dataDir, 'workspace.db.bak.1'))).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  it('裁剪超过保留期的自动项目备份，并保留最新一份', async () => {
    let clock = Date.parse('2026-12-01T00:00:00.000Z');
    const ws = createTestWorkspace({ now: () => new Date(clock) });
    try {
      const { projects } = ws.ctx;
      const created = projects.create('备份清理');
      let document = created.document;
      let revision = created.revision;
      for (let i = 1; i <= 3; i += 1) {
        clock += 11 * 60 * 1000;
        document = { ...document, nodes: [{ id: `n_${i}`, type: 'prompt', x: i, y: i, width: 300, height: 180, data: { text: `v${i}` } }] };
        const result = projects.save({ id: created.id, document, baseRevision: revision });
        revision = result.revision;
      }
      expect(projects.backups(created.id)).toHaveLength(3);
      // 推进到保留期之后，自动清理应删除旧自动备份，但保留最新一份
      clock += 10 * 24 * 60 * 60 * 1000;
      ws.ctx.config.update({ retentionDays: 2 });
      const result = await ws.ctx.gc();
      expect(result.deletedBackups).toBeGreaterThanOrEqual(2);
      const remaining = projects.backups(created.id);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.nodeCount).toBe(1);
    } finally {
      ws.cleanup();
    }
  });
});
