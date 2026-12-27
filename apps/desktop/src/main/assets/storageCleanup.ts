import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readdir, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { GcResult } from '../../shared/api';
import type { Db } from '../db/database';
import type { WorkspacePaths } from '../env';
import type { Logger } from '../logger';
import type { AssetStore } from './assetStore';
import { runAssetGc } from './gcService';

export interface StorageCleanupOptions {
  db: Db;
  paths: WorkspacePaths;
  assets: AssetStore;
  retentionDays: number;
  now?: () => Date;
  logger?: Logger;
}

interface DirEntryInfo {
  path: string;
  size: number;
  mtimeMs: number;
}

async function walkFiles(root: string): Promise<DirEntryInfo[]> {
  const out: DirEntryInfo[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        try {
          const info = await stat(full);
          out.push({ path: full, size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // 文件可能刚好被删除
        }
      }
    }
  };
  await walk(root);
  return out;
}

async function removeEmptyDirs(root: string): Promise<void> {
  const walk = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let empty = true;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const child = path.join(dir, entry.name);
        const childEmpty = await walk(child);
        if (childEmpty) {
          await rm(child, { recursive: true, force: true }).catch(() => undefined);
        } else {
          empty = false;
        }
      } else {
        empty = false;
      }
    }
    return empty;
  };
  await walk(root);
}

async function removeFile(filePath: string): Promise<number> {
  try {
    const info = await stat(filePath);
    await unlink(filePath);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

async function dirSize(dir: string): Promise<number> {
  const files = await walkFiles(dir);
  return files.reduce((sum, file) => sum + file.size, 0);
}

async function pruneDatabaseBackups(db: Db, retentionDays: number, nowMs: number): Promise<number> {
  let deleted = 0;
  // 已删除项目的孤立备份
  const orphan = db.prepare('DELETE FROM project_backups WHERE project_id NOT IN (SELECT id FROM projects)').run();
  deleted += Number(orphan.changes ?? 0);
  // 超过保留期的自动备份：每个项目始终至少保留最新一份
  const cutoff = nowMs - Math.max(0, retentionDays) * 24 * 60 * 60 * 1000;
  const cutoffIso = new Date(cutoff).toISOString();
  const rows = db
    .prepare(
      `SELECT id, project_id FROM project_backups
       WHERE reason = 'auto' AND created_at < ?
         AND id NOT IN (
           SELECT id FROM project_backups pb2
           WHERE pb2.project_id = project_backups.project_id
           ORDER BY pb2.id DESC LIMIT 1
         )`
    )
    .all(cutoffIso) as unknown as Array<{ id: number }>;
  if (rows.length > 0) {
    const remove = db.prepare('DELETE FROM project_backups WHERE id = ?');
    for (const row of rows) {
      const result = remove.run(row.id);
      deleted += Number(result.changes ?? 0);
    }
  }
  return deleted;
}

async function pruneThumbs(
  db: Db,
  paths: WorkspacePaths,
  logger?: Logger
): Promise<{ deleted: number; freedBytes: number }> {
  const assetRows = db.prepare('SELECT sha256 FROM assets').all() as unknown as Array<{ sha256: string }>;
  const validAssetHashes = new Set(assetRows.map((row) => row.sha256));
  const entryRows = db
    .prepare("SELECT folder_id, rel_path, mtime_ms FROM folder_entries WHERE status = 'ok'")
    .all() as unknown as Array<{ folder_id: string; rel_path: string; mtime_ms: number }>;
  const validFolderFingerprints = new Set(
    entryRows.map((row) => createHash('sha1').update(`${row.folder_id}|${row.rel_path}|${row.mtime_ms}`).digest('hex'))
  );
  const keepAsset = /^([a-f0-9]{64})_\d+\.jpg$/;
  const keepFolder = /^([a-f0-9]{40})_\d+\.jpg$/;
  let deleted = 0;
  let freedBytes = 0;
  const MAX_THUMB_CACHE_BYTES = 64 * 1024 * 1024;
  const kept: DirEntryInfo[] = [];

  const pruneDir = async (dir: string, matcher: RegExp, valid: Set<string>): Promise<void> => {
    if (!existsSync(dir)) return;
    for (const file of await walkFiles(dir)) {
      const name = path.basename(file.path);
      const match = matcher.exec(name);
      if (!match || !valid.has(match[1] as string)) {
        const freed = await removeFile(file.path);
        if (freed > 0 || !existsSync(file.path)) {
          deleted += 1;
          freedBytes += freed;
        }
        continue;
      }
      kept.push(file);
    }
  };

  await pruneDir(path.join(paths.thumbsDir, 'asset'), keepAsset, validAssetHashes);
  await pruneDir(path.join(paths.thumbsDir, 'folder'), keepFolder, validFolderFingerprints);

  kept.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  for (const file of kept) {
    total += file.size;
    if (total > MAX_THUMB_CACHE_BYTES) {
      const freed = await removeFile(file.path);
      deleted += 1;
      freedBytes += freed;
    }
  }
  await removeEmptyDirs(path.join(paths.thumbsDir, 'asset'));
  await removeEmptyDirs(path.join(paths.thumbsDir, 'folder'));
  if (deleted > 0) logger?.info('storage.thumbs_pruned', { deleted, freedBytes });
  return { deleted, freedBytes };
}

async function pruneLogs(logsDir: string, logger?: Logger): Promise<{ deleted: number; freedBytes: number }> {
  let deleted = 0;
  let freedBytes = 0;
  let names: string[];
  try {
    names = await readdir(logsDir);
  } catch {
    return { deleted, freedBytes };
  }
  for (const name of names) {
    const match = /^canvas\.log(?:\.(\d+))?$/.exec(name);
    if (!match) continue;
    const index = match[1] === undefined ? 0 : Number(match[1]);
    // 只保留当前日志与最新一份轮转日志（canvas.log / canvas.log.1）
    if (index <= 1) continue;
    const freed = await removeFile(path.join(logsDir, name));
    deleted += 1;
    freedBytes += freed;
  }
  if (deleted > 0) logger?.info('storage.logs_pruned', { deleted, freedBytes });
  return { deleted, freedBytes };
}

async function pruneHandoffSessions(
  db: Db,
  paths: WorkspacePaths,
  logger?: Logger
): Promise<{ deletedDirs: number; freedBytes: number }> {
  const sessionsRoot = path.join(paths.handoffDir, 'sessions');
  if (!existsSync(sessionsRoot)) return { deletedDirs: 0, freedBytes: 0 };
  const activeRows = db
    .prepare("SELECT id FROM edit_sessions WHERE status IN ('editing', 'degraded')")
    .all() as unknown as Array<{ id: string }>;
  const active = new Set(activeRows.map((row) => row.id));
  let deletedDirs = 0;
  let freedBytes = 0;
  let entries;
  try {
    entries = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return { deletedDirs, freedBytes };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (active.has(entry.name)) continue;
    const dir = path.join(sessionsRoot, entry.name);
    const size = await dirSize(dir);
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
      deletedDirs += 1;
      freedBytes += size;
    } catch {
      // 被 PhotoCraft 占用时稍后再次清理
    }
  }
  if (deletedDirs > 0) logger?.info('storage.handoff_pruned', { deletedDirs, freedBytes });
  return { deletedDirs, freedBytes };
}

async function pruneAssetTmp(paths: WorkspacePaths, assets: AssetStore): Promise<{ deleted: number; freedBytes: number }> {
  const tmpDir = path.join(paths.assetsDir, 'tmp');
  if (!existsSync(tmpDir)) return { deleted: 0, freedBytes: 0 };
  let deleted = 0;
  let freedBytes = 0;
  for (const file of await walkFiles(tmpDir)) {
    if (assets.isPendingFile(file.path)) continue;
    const freed = await removeFile(file.path);
    deleted += 1;
    freedBytes += freed;
  }
  return { deleted, freedBytes };
}

async function pruneOrphanAssetFiles(
  db: Db,
  paths: WorkspacePaths,
  assets: AssetStore,
  logger?: Logger
): Promise<{ deleted: number; freedBytes: number }> {
  const rows = db.prepare('SELECT sha256, ext FROM assets').all() as unknown as Array<{ sha256: string; ext: string }>;
  const validNames = new Set(rows.map((row) => `${row.sha256}.${row.ext}`.toLowerCase()));
  const shaDir = path.join(paths.assetsDir, 'sha256');
  if (!existsSync(shaDir)) return { deleted: 0, freedBytes: 0 };
  let deleted = 0;
  let freedBytes = 0;
  for (const file of await walkFiles(shaDir)) {
    if (assets.isPendingFile(file.path)) continue;
    if (validNames.has(path.basename(file.path).toLowerCase())) continue;
    const freed = await removeFile(file.path);
    deleted += 1;
    freedBytes += freed;
  }
  await removeEmptyDirs(shaDir);
  if (deleted > 0) logger?.info('storage.orphan_assets_pruned', { deleted, freedBytes });
  return { deleted, freedBytes };
}

async function pruneDataDirBackups(paths: WorkspacePaths): Promise<number> {
  let freed = 0;
  for (const name of ['workspace.db.bak', 'workspace.db.bak.1']) {
    const target = path.join(paths.dataDir, name);
    if (existsSync(target)) freed += await removeFile(target);
  }
  return freed;
}

function fileSizeSafe(filePath: string): number {
  try {
    return statSync(filePath).size;
  } catch {
    return 0;
  }
}

function optimizeDatabase(db: Db, dbPath: string, vacuum: boolean): number {
  const before = dbPath !== ':memory:' && existsSync(dbPath) ? fileSizeSafe(dbPath) : 0;
  try {
    db.exec('PRAGMA optimize;');
  } catch {
    // ignore
  }
  if (vacuum) {
    try {
      db.exec('VACUUM;');
    } catch {
      // 有活动语句时跳过 VACUUM，下一次清理再执行
    }
  }
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore
  }
  const after = dbPath !== ':memory:' && existsSync(dbPath) ? fileSizeSafe(dbPath) : 0;
  return Math.max(0, before - after);
}

/**
 * 完整存储清理：未引用素材 GC + 过期项目备份 + 孤立缩略图/临时文件/孤立素材文件 +
 * 非活动 handoff 会话目录 + 多余日志轮转文件 + 数据库整理（VACUUM / WAL 截断）。
 */
export async function runStorageCleanup(opts: StorageCleanupOptions): Promise<GcResult> {
  const now = opts.now ?? (() => new Date());
  const base = await runAssetGc({ db: opts.db, assets: opts.assets, retentionDays: opts.retentionDays, now });
  let freed = 0;
  const deletedBackups = await pruneDatabaseBackups(opts.db, opts.retentionDays, now().getTime());
  const thumbs = await pruneThumbs(opts.db, opts.paths, opts.logger);
  const tmp = await pruneAssetTmp(opts.paths, opts.assets);
  const orphans = await pruneOrphanAssetFiles(opts.db, opts.paths, opts.assets, opts.logger);
  const handoff = await pruneHandoffSessions(opts.db, opts.paths, opts.logger);
  const logs = await pruneLogs(opts.paths.logsDir, opts.logger);
  const dataBackups = await pruneDataDirBackups(opts.paths);
  freed += thumbs.freedBytes + tmp.freedBytes + orphans.freedBytes + handoff.freedBytes + logs.freedBytes + dataBackups;
  const dbFreed = optimizeDatabase(opts.db, opts.paths.dbPath, base.deletedAssets > 0 || deletedBackups > 0);
  freed += dbFreed;
  const cleanupFreedBytes = Math.max(0, freed);
  if (deletedBackups > 0 || cleanupFreedBytes > 0) {
    opts.logger?.info('storage.cleanup', {
      deletedBackups,
      deletedThumbs: thumbs.deleted,
      deletedTempFiles: tmp.deleted,
      deletedOrphanAssets: orphans.deleted,
      deletedHandoffDirs: handoff.deletedDirs,
      deletedLogs: logs.deleted,
      freedBytes: cleanupFreedBytes
    });
  }
  return {
    ...base,
    freedBytes: base.freedBytes + cleanupFreedBytes,
    deletedBackups,
    deletedThumbs: thumbs.deleted,
    deletedTempFiles: tmp.deleted,
    deletedHandoffDirs: handoff.deletedDirs,
    deletedLogs: logs.deleted,
    cleanupFreedBytes
  };
}
