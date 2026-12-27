import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readdir, readFile, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import {
  EV,
  type FolderAddInput,
  type FolderChangeEvent,
  type FolderEntriesInput,
  type FolderEntry,
  type FolderEntryStatus,
  type FolderPage,
  type FolderScanEvent,
  type FolderSource,
  type FolderStatus,
  type FolderUpdateInput
} from '../../shared/api';
import type { Db } from '../db/database';
import type { WorkspacePaths } from '../env';
import { AppError } from '../errors';
import type { EventSink } from '../events';
import { makeId } from '../ids';
import type { Logger } from '../logger';
import { folderFileUrl, folderThumbUrl } from '../assets/urls';
import { isSupportedImageFileName } from '../assets/imageCodec';
import { assertSafeRelPath, normalizeRelPath, resolveFolderFilePath } from './pathSafety';
import { probeSingleFile, scanFolder, shouldIgnoreFileName, type ScannedEntry } from './scanner';

export interface FolderRow {
  id: string;
  path: string;
  path_canonical: string;
  recursive: number;
  created_at: string;
  last_scan_at: string | null;
  status: string;
}

interface EntryRow {
  folder_id: string;
  rel_path: string;
  name: string;
  size: number;
  mtime_ms: number;
  width: number | null;
  height: number | null;
  format: string | null;
  status: string;
  reason: string | null;
  indexed_at: string;
}

export interface FolderServiceDeps {
  db: Db;
  paths: WorkspacePaths;
  events: EventSink;
  logger?: Logger;
  now?: () => Date;
  /** 测试中可关闭文件监听 */
  watch?: boolean;
  debounceMs?: number;
}

export interface ResolvedFolderFile {
  absolutePath: string;
  folderId: string;
  relPath: string;
  mime: string | null;
  format: string | null;
  width: number | null;
  height: number | null;
  size: number;
  mtimeMs: number;
}

const MIME_BY_FORMAT: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tiff: 'image/tiff',
  bmp: 'image/bmp'
};

/**
 * 本地文件夹参考图服务：注册、后台扫描、增量索引、文件监听与路径越权校验。
 * 文件夹只读；图片在被用于生成或 PhotoCraft 前不复制到素材库。
 */
export class FolderService {
  private readonly db: Db;
  private readonly paths: WorkspacePaths;
  private readonly events: EventSink;
  private readonly logger?: Logger;
  private readonly now: () => Date;
  private readonly watchEnabled: boolean;
  private readonly debounceMs: number;
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly readyWatchers = new Set<string>();
  private readonly scanning = new Set<string>();
  private readonly rescanQueued = new Set<string>();
  private readonly pendingPaths = new Map<string, Set<string>>();
  private readonly changeTimers = new Map<string, NodeJS.Timeout>();
  private readonly rescanTimers = new Map<string, NodeJS.Timeout>();
  private readonly activeTasks = new Set<Promise<unknown>>();

  constructor(deps: FolderServiceDeps) {
    this.db = deps.db;
    this.paths = deps.paths;
    this.events = deps.events;
    this.logger = deps.logger;
    this.now = deps.now ?? (() => new Date());
    this.watchEnabled = deps.watch ?? true;
    this.debounceMs = deps.debounceMs ?? 400;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private folderRow(folderId: string): FolderRow | null {
    const row = this.db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined;
    return row ?? null;
  }

  private requireFolderRow(folderId: string): FolderRow {
    const row = this.folderRow(folderId);
    if (!row) throw new AppError('folder_not_found', '文件夹来源不存在或已被移除');
    return row;
  }

  private computeStatus(row: FolderRow): FolderStatus {
    if (this.scanning.has(row.id)) return 'scanning';
    try {
      return existsSync(row.path) && statSync(row.path).isDirectory() ? 'available' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  private countsFor(folderId: string): { entryCount: number; okCount: number; missingCount: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                SUM(CASE WHEN status = 'missing' THEN 1 ELSE 0 END) AS missing
         FROM folder_entries WHERE folder_id = ?`
      )
      .get(folderId) as { total: number; ok: number | null; missing: number | null } | undefined;
    return { entryCount: Number(row?.total ?? 0), okCount: Number(row?.ok ?? 0), missingCount: Number(row?.missing ?? 0) };
  }

  private toSource(row: FolderRow): FolderSource {
    const status = this.computeStatus(row);
    if (status !== row.status && status !== 'scanning') {
      this.db.prepare('UPDATE folders SET status = ? WHERE id = ?').run(status, row.id);
    }
    const counts = this.countsFor(row.id);
    return {
      id: row.id,
      name: path.basename(row.path) || row.path,
      path: row.path,
      pathCanonical: row.path_canonical,
      recursive: row.recursive === 1,
      createdAt: row.created_at,
      lastScanAt: row.last_scan_at,
      status,
      ...counts
    };
  }

  listFolders(): FolderSource[] {
    const rows = this.db.prepare('SELECT * FROM folders ORDER BY created_at ASC').all() as unknown as FolderRow[];
    return rows.map((row) => this.toSource(row));
  }

  getFolder(folderId: string): FolderSource {
    return this.toSource(this.requireFolderRow(folderId));
  }

  async add(input: FolderAddInput): Promise<FolderSource> {
    if (!input || typeof input.path !== 'string' || !input.path.trim()) {
      throw new AppError('folder_invalid', '请选择一个文件夹');
    }
    const inputPath = path.resolve(input.path);
    let info;
    try {
      info = await stat(inputPath);
    } catch {
      throw new AppError('folder_not_found', '文件夹不存在或无法访问');
    }
    if (!info.isDirectory()) throw new AppError('folder_invalid', '只能添加文件夹');
    let canonical: string;
    try {
      canonical = await realpath(inputPath);
    } catch {
      throw new AppError('folder_not_found', '文件夹无法访问');
    }
    const existing = this.db.prepare('SELECT * FROM folders WHERE path_canonical = ?').get(canonical) as FolderRow | undefined;
    if (existing) {
      if (input.recursive !== undefined && (existing.recursive === 1) !== input.recursive) {
        return this.update({ folderId: existing.id, recursive: input.recursive });
      }
      this.startWatcher(existing);
      this.kickScan(existing.id);
      return this.getFolder(existing.id);
    }
    const id = makeId('fld', 14);
    const recursive = input.recursive === true ? 1 : 0;
    this.db
      .prepare('INSERT INTO folders (id, path, path_canonical, recursive, created_at, last_scan_at, status) VALUES (?, ?, ?, ?, ?, NULL, ?)')
      .run(id, inputPath, canonical, recursive, this.nowIso(), 'available');
    const row = this.requireFolderRow(id);
    this.startWatcher(row);
    this.kickScan(id);
    this.logger?.info('folder.added', { folderId: id, recursive: recursive === 1 });
    return this.getFolder(id);
  }

  /** 等待初始扫描完成（测试与内部使用）。 */
  async addAndScan(input: FolderAddInput): Promise<FolderSource> {
    const source = await this.add(input);
    await this.rescan(source.id);
    await this.waitForIdle();
    return this.getFolder(source.id);
  }

  update(input: FolderUpdateInput): FolderSource {
    const row = this.requireFolderRow(input.folderId);
    if (input.recursive !== undefined) {
      const next = input.recursive ? 1 : 0;
      if (next !== row.recursive) {
        this.db.prepare('UPDATE folders SET recursive = ? WHERE id = ?').run(next, row.id);
        this.closeWatcher(row.id);
        const updated = this.requireFolderRow(row.id);
        this.startWatcher(updated);
        this.kickScan(row.id);
      }
    }
    return this.getFolder(row.id);
  }

  /** 及时删除已移除/已变化文件夹条目的缩略图缓存。 */
  private pruneEntryThumbs(folderId: string, entries: Array<{ rel_path: string; mtime_ms: number }>): void {
    if (entries.length === 0) return;
    void (async () => {
      for (const entry of entries) {
        const fingerprint = createHash('sha1').update(`${folderId}|${entry.rel_path}|${entry.mtime_ms}`).digest('hex');
        const dir = path.join(this.paths.thumbsDir, 'folder', fingerprint.slice(0, 2));
        try {
          const names = await readdir(dir);
          for (const name of names) {
            if (!name.startsWith(`${fingerprint}_`)) continue;
            await unlink(path.join(dir, name)).catch(() => undefined);
          }
        } catch {
          // 缩略图目录不存在或无法访问时忽略
        }
      }
    })().catch(() => undefined);
  }

  remove(folderId: string): void {
    this.requireFolderRow(folderId);
    const removedEntries = this.db.prepare('SELECT rel_path, mtime_ms FROM folder_entries WHERE folder_id = ?').all(folderId) as unknown as Array<{
      rel_path: string;
      mtime_ms: number;
    }>;
    this.closeWatcher(folderId);
    const timer = this.changeTimers.get(folderId);
    if (timer) clearTimeout(timer);
    const rtimer = this.rescanTimers.get(folderId);
    if (rtimer) clearTimeout(rtimer);
    this.changeTimers.delete(folderId);
    this.rescanTimers.delete(folderId);
    this.pendingPaths.delete(folderId);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM folder_entries WHERE folder_id = ?').run(folderId);
      this.db.prepare('DELETE FROM folders WHERE id = ?').run(folderId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.pruneEntryThumbs(folderId, removedEntries);
    this.logger?.info('folder.removed', { folderId });
  }

  // ---------- 扫描 ----------

  private kickScan(folderId: string): void {
    const task = this.runScan(folderId, 'scan').catch((error) => {
      this.logger?.error('folder.scan_failed', { folderId, message: error instanceof Error ? error.message : String(error) });
    });
    this.activeTasks.add(task);
    void task.finally(() => this.activeTasks.delete(task));
  }

  /** 完整对账扫描（可等待）。 */
  async rescan(folderId: string): Promise<void> {
    this.requireFolderRow(folderId);
    await this.runScan(folderId, 'manual');
  }

  private async runScan(folderId: string, reason: FolderChangeEvent['reason']): Promise<void> {
    if (this.scanning.has(folderId)) {
      this.rescanQueued.add(folderId);
      return;
    }
    const row = this.folderRow(folderId);
    if (!row) return;
    this.scanning.add(folderId);
    this.emitScan({ folderId, scanned: 0, done: false });
    try {
      const entries = await scanFolder(row.path, {
        recursive: row.recursive === 1,
        onProgress: (scanned) => this.emitScan({ folderId, scanned, done: false })
      });
      if (!this.folderRow(folderId)) return;
      const result = this.syncEntries(folderId, entries);
      this.db
        .prepare("UPDATE folders SET last_scan_at = ?, status = 'available' WHERE id = ?")
        .run(this.nowIso(), folderId);
      const status = this.computeStatus({ ...row, last_scan_at: this.nowIso() });
      if (status === 'unavailable') {
        this.db.prepare("UPDATE folders SET status = 'unavailable' WHERE id = ?").run(folderId);
      }
      this.events.emit(EV.foldersChanged, {
        folderId,
        added: result.added,
        updated: result.updated,
        removed: result.removed,
        reason
      } satisfies FolderChangeEvent);
      this.logger?.info('folder.scanned', { folderId, count: entries.length, added: result.added, updated: result.updated, removed: result.removed });
    } catch (error) {
      this.logger?.warn('folder.scan_error', { folderId, message: error instanceof Error ? error.message : String(error) });
      // 路径可能已不可用：保留已索引条目与用户勾选
      const current = this.folderRow(folderId);
      if (current && this.computeStatus(current) === 'unavailable') {
        this.db.prepare("UPDATE folders SET status = 'unavailable' WHERE id = ?").run(folderId);
        this.events.emit(EV.foldersChanged, { folderId, added: 0, updated: 0, removed: 0, reason } satisfies FolderChangeEvent);
      }
    } finally {
      this.scanning.delete(folderId);
      this.emitScan({ folderId, scanned: this.countsFor(folderId).entryCount, done: true });
      if (this.rescanQueued.delete(folderId)) {
        this.kickScan(folderId);
      }
    }
  }

  private emitScan(payload: FolderScanEvent): void {
    this.events.emit(EV.foldersScan, payload);
  }

  /** 把一次完整扫描结果同步进 folder_entries，并返回变化计数。 */
  private syncEntries(folderId: string, scanned: ScannedEntry[]): { added: number; updated: number; removed: number } {
    const existingRows = this.db.prepare('SELECT * FROM folder_entries WHERE folder_id = ?').all(folderId) as unknown as EntryRow[];
    const existing = new Map(existingRows.map((row) => [row.rel_path, row]));
    const indexedAt = this.nowIso();
    let added = 0;
    let updated = 0;
    let removed = 0;
    const seen = new Set<string>();
    const staleThumbs: Array<{ rel_path: string; mtime_ms: number }> = [];
    const upsert = this.db.prepare(
      `INSERT INTO folder_entries (folder_id, rel_path, name, size, mtime_ms, width, height, format, status, reason, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(folder_id, rel_path) DO UPDATE SET
         name = excluded.name, size = excluded.size, mtime_ms = excluded.mtime_ms,
         width = excluded.width, height = excluded.height, format = excluded.format,
         status = excluded.status, reason = excluded.reason, indexed_at = excluded.indexed_at`
    );
    const markMissing = this.db.prepare("UPDATE folder_entries SET status = 'missing', reason = ?, indexed_at = ? WHERE folder_id = ? AND rel_path = ?");
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of scanned) {
        seen.add(entry.relPath);
        const prev = existing.get(entry.relPath);
        if (!prev) {
          added += 1;
          upsert.run(folderId, entry.relPath, entry.name, entry.size, entry.mtimeMs, entry.width, entry.height, entry.format, entry.status, entry.reason, indexedAt);
        } else if (
          prev.size !== entry.size ||
          prev.mtime_ms !== entry.mtimeMs ||
          prev.status !== entry.status ||
          prev.width !== entry.width ||
          prev.height !== entry.height ||
          prev.format !== entry.format ||
          prev.reason !== entry.reason
        ) {
          updated += 1;
          if (prev.mtime_ms !== entry.mtimeMs) staleThumbs.push({ rel_path: prev.rel_path, mtime_ms: prev.mtime_ms });
          upsert.run(folderId, entry.relPath, entry.name, entry.size, entry.mtimeMs, entry.width, entry.height, entry.format, entry.status, entry.reason, indexedAt);
        }
      }
      for (const prev of existingRows) {
        if (seen.has(prev.rel_path)) continue;
        if (prev.status === 'missing') continue;
        removed += 1;
        staleThumbs.push({ rel_path: prev.rel_path, mtime_ms: prev.mtime_ms });
        markMissing.run('文件已被删除或移动', indexedAt, folderId, prev.rel_path);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.pruneEntryThumbs(folderId, staleThumbs);
    return { added, updated, removed };
  }

  // ---------- 查询 ----------

  entries(input: FolderEntriesInput): FolderPage {
    const pageSize = Math.min(500, Math.max(1, Math.floor(input.pageSize ?? 120)));
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const row = this.requireFolderRow(input.folderId);
    const folders = this.toSource(row);
    const query = (input.query ?? '').trim();
    const escapedQuery = query.replace(/[\\%_]/g, (match) => `\\${match}`);
    // dir === undefined 表示兼容旧的扁平列表（返回全部条目）；dir === '' 表示根目录按资源管理器方式只返回当前层文件。
    const navigating = input.dir !== undefined;
    const dir = navigating ? (input.dir === '' ? '' : assertSafeRelPath(input.dir ?? '')) : '';
    let where = 'folder_id = ?';
    const params: Array<string | number> = [row.id];
    if (query) {
      where += " AND (name LIKE ? ESCAPE '\\' OR rel_path LIKE ? ESCAPE '\\')";
      params.push(`%${escapedQuery}%`, `%${escapedQuery}%`);
      // 搜索限定在当前目录及其子目录内
      if (navigating && dir !== '') {
        where += " AND rel_path LIKE ? ESCAPE '\\'";
        params.push(`${dir.replace(/[\\%_]/g, (match) => `\\${match}`)}/%`);
      }
    } else if (navigating) {
      if (dir === '') {
        where += " AND rel_path NOT LIKE '%/%'";
      } else {
        const escapedDir = dir.replace(/[\\%_]/g, (match) => `\\${match}`);
        where += " AND rel_path LIKE ? ESCAPE '\\' AND substr(rel_path, ?) NOT LIKE '%/%'";
        params.push(`${escapedDir}/%`, dir.length + 2);
      }
    }
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS total FROM folder_entries WHERE ${where}`).get(...params) as { total: number };
    const rows = this.db
      .prepare(`SELECT * FROM folder_entries WHERE ${where} ORDER BY rel_path COLLATE NOCASE ASC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize) as unknown as EntryRow[];
    const items: FolderEntry[] = rows.map((entry) => this.toEntryDto(row.id, entry));
    const directories = query ? [] : this.listDirectories(row.id, dir);
    return { items, directories, dir, total: Number(totalRow.total), page, pageSize, folder: folders };
  }

  /** 列出当前目录的直接子文件夹（含子树图片数量）。 */
  private listDirectories(folderId: string, baseDir: string): FolderPage['directories'] {
    const prefix = baseDir ? `${baseDir}/` : '';
    const rows = this.db
      .prepare('SELECT rel_path FROM folder_entries WHERE folder_id = ?')
      .all(folderId) as unknown as Array<{ rel_path: string }>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (prefix && !row.rel_path.startsWith(prefix)) continue;
      const rest = row.rel_path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) continue;
      const name = rest.slice(0, slash);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, imageCount]) => ({
        relPath: prefix ? `${prefix}${name}` : name,
        name,
        imageCount
      }));
  }

  private toEntryDto(folderId: string, row: EntryRow): FolderEntry {
    const ok = row.status === 'ok';
    return {
      folderId,
      relPath: row.rel_path,
      name: row.name,
      size: row.size,
      mtimeMs: row.mtime_ms,
      width: row.width,
      height: row.height,
      format: row.format,
      status: row.status as FolderEntryStatus,
      reason: row.reason,
      thumbUrl: ok ? folderThumbUrl(folderId, row.rel_path, row.mtime_ms) : null,
      fileUrl: ok ? folderFileUrl(folderId, row.rel_path, row.mtime_ms) : ''
    };
  }

  getEntryRow(folderId: string, relPath: string): EntryRow | null {
    const row = this.db.prepare('SELECT * FROM folder_entries WHERE folder_id = ? AND rel_path = ?').get(folderId, relPath) as
      | EntryRow
      | undefined;
    return row ?? null;
  }

  /** 取单张图片的完整信息（含绝对路径），校验路径安全与文件存在。 */
  async resolveFile(folderId: string, relPath: string): Promise<ResolvedFolderFile> {
    const row = this.requireFolderRow(folderId);
    const safeRel = assertSafeRelPath(relPath);
    if (this.computeStatus(row) !== 'available') {
      throw new AppError('folder_unavailable', '文件夹不可用（可能已被移动、删除或盘符离线）');
    }
    const entry = this.getEntryRow(folderId, safeRel);
    if (!entry) throw new AppError('folder_file_missing', `文件不存在或已被移动：${safeRel}`);
    if (entry.status === 'missing') throw new AppError('folder_file_invalid', `已选图片已失效（被删除或移动）：${safeRel}`);
    if (entry.status !== 'ok') throw new AppError('folder_file_invalid', `图片不可用（${entry.reason ?? '不支持或已损坏'}）：${safeRel}`);
    if (shouldIgnoreFileName(entry.name) || !isSupportedImageFileName(entry.name)) {
      throw new AppError('folder_file_invalid', `不支持的文件类型：${safeRel}`);
    }
    const resolved = await resolveFolderFilePath(row.path_canonical, safeRel);
    let info;
    try {
      info = await stat(resolved.absolutePath);
    } catch {
      throw new AppError('folder_file_missing', `文件不存在或已被移动：${safeRel}`);
    }
    if (!info.isFile()) throw new AppError('folder_file_missing', `不是有效的文件：${safeRel}`);
    return {
      absolutePath: resolved.absolutePath,
      folderId,
      relPath: resolved.relPath,
      mime: entry.format ? (MIME_BY_FORMAT[entry.format] ?? null) : null,
      format: entry.format,
      width: entry.width,
      height: entry.height,
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs)
    };
  }

  async readFile(folderId: string, relPath: string): Promise<{ bytes: Buffer } & ResolvedFolderFile> {
    const resolved = await this.resolveFile(folderId, relPath);
    let bytes: Buffer;
    try {
      bytes = await readFile(resolved.absolutePath);
    } catch {
      throw new AppError('folder_file_missing', `读取文件失败：${resolved.relPath}`);
    }
    return { ...resolved, bytes };
  }

  /** 读取已索引条目的当前字节（供 asset:// 协议层生成缩略图/预览）。 */
  async readIndexedBytes(folderId: string, relPath: string): Promise<{ bytes: Buffer; entry: EntryRow }> {
    const row = this.requireFolderRow(folderId);
    const safeRel = assertSafeRelPath(relPath);
    const entry = this.getEntryRow(folderId, safeRel);
    if (!entry) throw new AppError('folder_file_missing', '文件不在索引中');
    const resolved = await resolveFolderFilePath(row.path_canonical, safeRel);
    const bytes = await readFile(resolved.absolutePath);
    return { bytes, entry };
  }

  // ---------- 监听 ----------

  private startWatcher(row: FolderRow): void {
    if (!this.watchEnabled || this.watchers.has(row.id)) return;
    if (!existsSync(row.path)) return;
    try {
      const recursive = row.recursive === 1;
      const watcher = chokidar.watch(row.path, {
        depth: recursive ? undefined : 0,
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
        // depth 已经限制了递归层级；这里只需跳过隐藏/临时文件与目录
        ignored: (watchedPath: string) => shouldIgnoreFileName(path.basename(watchedPath))
      });
      // 监听回调里的路径基于传给 chokidar 的 row.path；用它来计算相对路径，
      // 避免在含 8.3 短名（如 RUNNER~1）的路径上与规范化后的长路径不一致。
      const root = row.path;
      watcher.on('all', (eventName: string, changedPath: string) => {
        this.handleWatchEvent(row.id, root, eventName, changedPath);
      });
      // 监听就绪后做一次对账扫描，补齐监听启动期间发生的变化（类似 ReadDirectoryChangesW 溢出后的重扫）
      watcher.on('ready', () => {
        if (this.watchers.get(row.id) !== watcher) return;
        this.readyWatchers.add(row.id);
        this.kickScan(row.id);
      });
      watcher.on('error', (error: unknown) => {
        this.logger?.warn('folder.watch_error', { folderId: row.id, message: error instanceof Error ? error.message : String(error) });
        this.scheduleFullRescan(row.id);
      });
      this.watchers.set(row.id, watcher);
    } catch (error) {
      this.logger?.warn('folder.watch_failed', { folderId: row.id, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private closeWatcher(folderId: string): void {
    this.readyWatchers.delete(folderId);
    const watcher = this.watchers.get(folderId);
    if (watcher) {
      this.watchers.delete(folderId);
      void watcher.close().catch(() => undefined);
    }
  }

  /** 文件监听是否已经就绪（测试与内部诊断使用）。 */
  isWatcherReady(folderId: string): boolean {
    return this.readyWatchers.has(folderId);
  }

  private handleWatchEvent(folderId: string, root: string, eventName: string, changedPath: string): void {
    if (eventName === 'addDir' || eventName === 'unlinkDir') {
      this.scheduleFullRescan(folderId);
      return;
    }
    const rel = normalizeRelPath(path.relative(root, changedPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
    const base = rel.split('/').pop() ?? rel;
    if (shouldIgnoreFileName(base)) return;
    let pending = this.pendingPaths.get(folderId);
    if (!pending) {
      pending = new Set<string>();
      this.pendingPaths.set(folderId, pending);
    }
    pending.add(eventName === 'unlink' ? `-${rel}` : rel);
    const existingTimer = this.changeTimers.get(folderId);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      this.changeTimers.delete(folderId);
      const items = this.pendingPaths.get(folderId);
      this.pendingPaths.delete(folderId);
      if (!items || items.size === 0) return;
      const task = this.processChangedPaths(folderId, [...items]).catch((error) => {
        this.logger?.warn('folder.watch_process_failed', { folderId, message: error instanceof Error ? error.message : String(error) });
      });
      this.activeTasks.add(task);
      void task.finally(() => this.activeTasks.delete(task));
    }, this.debounceMs);
    this.changeTimers.set(folderId, timer);
  }

  private scheduleFullRescan(folderId: string): void {
    const existing = this.rescanTimers.get(folderId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.rescanTimers.delete(folderId);
      this.kickScan(folderId);
    }, Math.max(500, this.debounceMs));
    this.rescanTimers.set(folderId, timer);
  }

  /** 处理防抖后的增量变化：upsert 新/改文件，标记删除文件为 missing。 */
  private async processChangedPaths(folderId: string, items: string[]): Promise<void> {
    const row = this.folderRow(folderId);
    if (!row) return;
    let added = 0;
    let updated = 0;
    let removed = 0;
    const indexedAt = this.nowIso();
    const upsert = this.db.prepare(
      `INSERT INTO folder_entries (folder_id, rel_path, name, size, mtime_ms, width, height, format, status, reason, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(folder_id, rel_path) DO UPDATE SET
         name = excluded.name, size = excluded.size, mtime_ms = excluded.mtime_ms,
         width = excluded.width, height = excluded.height, format = excluded.format,
         status = excluded.status, reason = excluded.reason, indexed_at = excluded.indexed_at`
    );
    const markMissing = this.db.prepare("UPDATE folder_entries SET status = 'missing', reason = ?, indexed_at = ? WHERE folder_id = ? AND rel_path = ?");
    // 先在事务外完成异步文件探测，再在一个同步事务里落库，避免事务跨越 await。
    type Action =
      | { kind: 'missing'; relPath: string }
      | { kind: 'upsert'; entry: ScannedEntry; isNew: boolean; prev: EntryRow | null };
    const actions: Action[] = [];
    for (const rawItem of items) {
      const isDelete = rawItem.startsWith('-');
      const relPath = isDelete ? rawItem.slice(1) : rawItem;
      const prev = this.getEntryRow(folderId, relPath);
      if (isDelete) {
        if (prev && prev.status !== 'missing') actions.push({ kind: 'missing', relPath });
        continue;
      }
      let probed: ScannedEntry | null;
      try {
        probed = await probeSingleFile(row.path, relPath);
      } catch {
        probed = null;
      }
      if (!probed) {
        if (prev && prev.status !== 'missing') actions.push({ kind: 'missing', relPath });
        continue;
      }
      if (!prev) {
        actions.push({ kind: 'upsert', entry: probed, isNew: true, prev: null });
      } else if (
        prev.size !== probed.size ||
        prev.mtime_ms !== probed.mtimeMs ||
        prev.status !== probed.status ||
        prev.width !== probed.width ||
        prev.height !== probed.height ||
        prev.format !== probed.format ||
        prev.reason !== probed.reason
      ) {
        actions.push({ kind: 'upsert', entry: probed, isNew: false, prev });
      }
    }
    if (actions.length === 0) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const action of actions) {
        if (action.kind === 'missing') {
          markMissing.run('文件已被删除或移动', indexedAt, folderId, action.relPath);
          removed += 1;
        } else {
          const entry = action.entry;
          upsert.run(folderId, entry.relPath, entry.name, entry.size, entry.mtimeMs, entry.width, entry.height, entry.format, entry.status, entry.reason, indexedAt);
          if (action.isNew) added += 1;
          else updated += 1;
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    if (added || updated || removed) {
      this.db.prepare('UPDATE folders SET last_scan_at = ? WHERE id = ?').run(indexedAt, folderId);
      this.events.emit(EV.foldersChanged, { folderId, added, updated, removed, reason: 'watch' } satisfies FolderChangeEvent);
    }
  }

  /** 等待所有后台扫描/监听任务结束（测试用）。 */
  async waitForIdle(): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      const timers = [...this.changeTimers.values(), ...this.rescanTimers.values()];
      if (this.activeTasks.size === 0 && this.scanning.size === 0 && timers.length === 0) return;
      if (timers.length > 0 && this.activeTasks.size === 0 && this.scanning.size === 0) {
        // 等待防抖定时器触发
        await new Promise((resolve) => setTimeout(resolve, this.debounceMs + 150));
        continue;
      }
      await Promise.race([...this.activeTasks, new Promise((resolve) => setTimeout(resolve, 50))]);
    }
  }

  dispose(): void {
    for (const watcher of this.watchers.values()) {
      void watcher.close().catch(() => undefined);
    }
    this.watchers.clear();
    for (const timer of this.changeTimers.values()) clearTimeout(timer);
    for (const timer of this.rescanTimers.values()) clearTimeout(timer);
    this.changeTimers.clear();
    this.rescanTimers.clear();
  }
}

export { normalizeRelPath };
