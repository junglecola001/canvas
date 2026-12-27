import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { ImageVersion } from '@canvas/canvas-core';
import {
  EV,
  type PhotoCraftBeginInput,
  type PhotoCraftBeginResult,
  type PhotoCraftBindInput,
  type PhotoCraftPullInput,
  type PhotoCraftSession,
  type PhotoCraftStatus,
  type PhotoCraftVersionEvent
} from '../../shared/api';
import type { AssetStore } from '../assets/assetStore';
import { MAX_ASSET_BYTES, convertImageToExtension, convertToPng, sha256Hex, verifyDecodable } from '../assets/imageCodec';
import { assetThumbUrl, assetUrl } from '../assets/urls';
import { getMeta, setMeta, type Db } from '../db/database';
import type { WorkspacePaths } from '../env';
import { AppError } from '../errors';
import type { EventSink } from '../events';
import type { FolderService } from '../folders/folderService';
import { makeId } from '../ids';
import type { Logger } from '../logger';
import { detectPhotoCraft } from './detect';
import {
  ControlClient,
  ControlError,
  extractSessionsFromList,
  findActiveSessionPath,
  type ControlClientOptions
} from './controlClient';

interface SessionRow {
  id: string;
  project_id: string;
  source_node_id: string;
  source_asset_id: string | null;
  source_label: string | null;
  result_node_id: string | null;
  source_file: string | null;
  handoff_rel_dir: string;
  status: string;
  mode: string;
  managed_doc_path: string | null;
  last_version: number;
  last_hash: string | null;
  versions_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface InstanceInfo {
  pid: number | null;
  port: number;
  tokenFile: string;
  instanceId: string;
  createdAt: string;
}

export interface SpawnResult {
  pid?: number;
  unref?: () => void;
}

export type SpawnImpl = (exe: string, args: string[], opts: { detached: boolean; stdio: 'ignore'; windowsHide?: boolean }) => SpawnResult;

export interface PhotoCraftServiceDeps {
  db: Db;
  paths: WorkspacePaths;
  assets: AssetStore;
  folders: FolderService;
  events: EventSink;
  getConfiguredPath: () => string | null;
  setConfiguredPath: (exePath: string | null) => void;
  logger?: Logger;
  now?: () => Date;
  detect?: typeof detectPhotoCraft;
  spawnImpl?: SpawnImpl;
  clientFactory?: (opts: ControlClientOptions) => ControlClient;
  isProcessAlive?: (pid: number) => boolean;
  openExternal?: (url: string) => Promise<void>;
  waitForInstanceMs?: number;
  pullWaitMs?: number;
  watch?: boolean;
  applyAcl?: boolean;
}

const INSTANCE_META_KEY = 'photocraft.instance';
const SUPPORTED_RESULT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tif', '.tiff', '.bmp']);
const DEFAULT_INSTANCE_WAIT_MS = 20_000;
const DEFAULT_PULL_WAIT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultSpawn(exe: string, args: string[], opts: { detached: boolean; stdio: 'ignore'; windowsHide?: boolean }): SpawnResult {
  const child = spawn(exe, args, { detached: opts.detached, stdio: opts.stdio, windowsHide: opts.windowsHide ?? false });
  child.on('error', () => undefined);
  child.unref();
  return { pid: child.pid, unref: () => child.unref() };
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('无法分配回环端口'))));
    });
  });
}

function relativePosix(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}

/**
 * PhotoCraft 集成：检测、受管实例生命周期、编辑会话、文件监听回传与手动「取回最新版本」。
 *
 * 安全与生命周期约定：
 * - 受管实例通过 `--control <port> --control-token-file <handoff>/control/<id>.token --automation-read-root <handoff> --automation-write-root <handoff>` 启动；
 * - 只使用 challenge 认证；token 文件权限尽量收紧为当前用户；
 * - app.open / app.save 的路径严格限制为 `sessions/<sessionId>/...` 相对路径；
 * - 应用退出不结束受管 PhotoCraft；下次启动尝试重连；
 * - 控制通道不可用时自动降级为“直接打开文件 + 文件监听”。
 */
export class PhotoCraftService {
  private readonly db: Db;
  private readonly paths: WorkspacePaths;
  private readonly assets: AssetStore;
  private readonly folders: FolderService;
  private readonly events: EventSink;
  private readonly logger?: Logger;
  private readonly now: () => Date;
  private readonly detectImpl: typeof detectPhotoCraft;
  private readonly spawnImpl: SpawnImpl;
  private readonly clientFactory: (opts: ControlClientOptions) => ControlClient;
  private readonly isProcessAlive: (pid: number) => boolean;
  private readonly openExternalImpl?: (url: string) => Promise<void>;
  private readonly waitForInstanceMs: number;
  private readonly pullWaitMs: number;
  private readonly watchEnabled: boolean;
  private readonly applyAcl: boolean;
  private readonly getConfiguredPath: () => string | null;
  private readonly setConfiguredPath: (exePath: string | null) => void;
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly pendingFiles = new Map<string, Set<string>>();
  private readonly fileTimers = new Map<string, NodeJS.Timeout>();
  private readonly processing = new Map<string, Promise<unknown>>();
  private client: ControlClient | null = null;
  private clientPort: number | null = null;
  private statusCache: { at: number; status: PhotoCraftStatus } | null = null;
  private disposed = false;

  constructor(deps: PhotoCraftServiceDeps) {
    this.db = deps.db;
    this.paths = deps.paths;
    this.assets = deps.assets;
    this.folders = deps.folders;
    this.events = deps.events;
    this.logger = deps.logger;
    this.now = deps.now ?? (() => new Date());
    this.detectImpl = deps.detect ?? detectPhotoCraft;
    this.spawnImpl = deps.spawnImpl ?? defaultSpawn;
    this.clientFactory = deps.clientFactory ?? ((opts) => new ControlClient(opts));
    this.isProcessAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
    this.openExternalImpl = deps.openExternal;
    this.waitForInstanceMs = deps.waitForInstanceMs ?? DEFAULT_INSTANCE_WAIT_MS;
    this.pullWaitMs = deps.pullWaitMs ?? DEFAULT_PULL_WAIT_MS;
    this.watchEnabled = deps.watch ?? true;
    this.applyAcl = deps.applyAcl ?? true;
    this.getConfiguredPath = deps.getConfiguredPath;
    this.setConfiguredPath = deps.setConfiguredPath;
    this.recoverWatchers();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  // ---------- 会话行 ----------

  private sessionRow(sessionId: string): SessionRow | null {
    const row = this.db.prepare('SELECT * FROM edit_sessions WHERE id = ?').get(sessionId) as unknown as SessionRow | undefined;
    return row ?? null;
  }

  private requireSession(sessionId: string): SessionRow {
    if (typeof sessionId !== 'string' || !sessionId) throw new AppError('session_not_found', '编辑会话不存在');
    const row = this.sessionRow(sessionId);
    if (!row) throw new AppError('session_not_found', '编辑会话不存在');
    return row;
  }

  private rowToSession(row: SessionRow): PhotoCraftSession {
    let versions: ImageVersion[] = [];
    try {
      const parsed = JSON.parse(row.versions_json);
      if (Array.isArray(parsed)) versions = parsed;
    } catch {
      versions = [];
    }
    const session: PhotoCraftSession = {
      id: row.id,
      projectId: row.project_id,
      sourceNodeId: row.source_node_id,
      resultNodeId: row.result_node_id,
      sourceAssetId: row.source_asset_id,
      sourceLabel: row.source_label,
      sourceFile: row.source_file ?? null,
      handoffRelDir: row.handoff_rel_dir,
      status: row.status as PhotoCraftSession['status'],
      mode: row.mode as PhotoCraftSession['mode'],
      managedDocPath: row.managed_doc_path,
      lastVersion: row.last_version,
      versions,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
    return session;
  }

  private updateSession(
    sessionId: string,
    patch: Partial<Pick<SessionRow, 'status' | 'mode' | 'managed_doc_path' | 'last_version' | 'last_hash' | 'versions_json' | 'last_error' | 'result_node_id'>>
  ): SessionRow {
    const current = this.requireSession(sessionId);
    const next: SessionRow = { ...current, ...patch, updated_at: this.nowIso() };
    this.db
      .prepare(
        `UPDATE edit_sessions SET status = ?, mode = ?, managed_doc_path = ?, last_version = ?, last_hash = ?, versions_json = ?, last_error = ?, result_node_id = ?, updated_at = ? WHERE id = ?`
      )
      .run(next.status, next.mode, next.managed_doc_path, next.last_version, next.last_hash, next.versions_json, next.last_error, next.result_node_id, next.updated_at, sessionId);
    return next;
  }

  // ---------- 检测 / 设置 ----------

  async status(force = false): Promise<PhotoCraftStatus> {
    const cached = this.statusCache;
    if (!force && cached && Date.now() - cached.at < 3000) return cached.status;
    const status = await this.detectImpl(this.getConfiguredPath());
    this.statusCache = { at: Date.now(), status };
    return status;
  }

  async setPath(exePath: string | null): Promise<PhotoCraftStatus> {
    if (exePath === null || exePath === '') {
      this.setConfiguredPath(null);
      this.statusCache = null;
      return this.status(true);
    }
    if (typeof exePath !== 'string' || !exePath.trim()) throw new AppError('photocraft_invalid_path', '请选择 PhotoCraft.exe');
    const { validatePhotoCraftExecutable } = await import('./detect');
    const validation = await validatePhotoCraftExecutable(exePath.trim());
    if (!validation.ok) throw new AppError('photocraft_invalid_path', `无法使用该文件：${validation.reason ?? '不是有效的 PhotoCraft 可执行文件'}`);
    this.setConfiguredPath(exePath.trim());
    this.statusCache = null;
    const status = await this.status(true);
    this.events.emit(EV.photocraftStatus, status);
    return status;
  }

  async redetect(): Promise<PhotoCraftStatus> {
    this.statusCache = null;
    const status = await this.status(true);
    this.events.emit(EV.photocraftStatus, status);
    return status;
  }

  async openDownloadPage(): Promise<void> {
    if (this.openExternalImpl) await this.openExternalImpl('https://github.com/storytold/photocraft/releases');
  }

  // ---------- 受管实例 ----------

  private readInstance(): InstanceInfo | null {
    const raw = getMeta(this.db, INSTANCE_META_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as InstanceInfo;
      if (parsed && typeof parsed.port === 'number' && typeof parsed.tokenFile === 'string') return parsed;
    } catch {
      // ignore
    }
    return null;
  }

  private writeInstance(info: InstanceInfo | null): void {
    if (info) setMeta(this.db, INSTANCE_META_KEY, JSON.stringify(info));
    else this.db.prepare('DELETE FROM app_meta WHERE key = ?').run(INSTANCE_META_KEY);
  }

  private clientFor(port: number, token: string): ControlClient {
    if (this.client && this.clientPort === port) return this.client;
    if (this.client) this.client.close();
    this.client = this.clientFactory({ port, token, host: '127.0.0.1' });
    this.clientPort = port;
    return this.client;
  }

  private dropClient(): void {
    if (this.client) this.client.close();
    this.client = null;
    this.clientPort = null;
  }

  /** 尽量把 token 文件权限收紧为仅当前用户（Windows 使用 icacls，失败不阻塞）。 */
  private restrictTokenAcl(tokenFile: string): void {
    if (process.platform !== 'win32' || !this.applyAcl) return;
    try {
      const user = process.env.USERNAME;
      if (!user) return;
      const result = spawn('icacls', [tokenFile, '/inheritance:r', '/grant:r', `${user}:(R,W)`], { stdio: 'ignore', windowsHide: true });
      result.on('error', () => undefined);
      result.unref();
    } catch {
      // ignore
    }
  }

  private async ensureManaged(): Promise<{ ok: true; client: ControlClient } | { ok: false; reason: string }> {
    // 1. 尝试重连上次启动的受管实例（应用退出不会结束它）
    const existing = this.readInstance();
    if (existing) {
      try {
        if (existsSync(existing.tokenFile)) {
          if (existing.pid === null || this.isProcessAlive(existing.pid)) {
            const token = readFileSync(existing.tokenFile, 'utf8').trim();
            if (/^[a-fA-F0-9]{64}$/.test(token)) {
              const client = this.clientFor(existing.port, token);
              await client.connect();
              return { ok: true, client };
            }
          }
        }
      } catch (error) {
        this.logger?.info('photocraft.instance_reconnect_failed', { message: error instanceof Error ? error.message : String(error) });
      }
      this.dropClient();
      this.writeInstance(null);
    }

    // 2. 启动新的受管实例
    const status = await this.status();
    if (status.status !== 'ready' || !status.path) {
      return { ok: false, reason: status.message };
    }
    const instanceId = makeId('pci', 8);
    const port = await getFreeLoopbackPort();
    const token = randomBytes(32).toString('hex');
    mkdirSync(path.join(this.paths.handoffDir, 'control'), { recursive: true });
    const tokenFile = path.join(this.paths.handoffDir, 'control', `${instanceId}.token`);
    writeFileSync(tokenFile, token, { encoding: 'utf8', mode: 0o600 });
    this.restrictTokenAcl(tokenFile);
    const args = [
      '--control',
      String(port),
      '--control-token-file',
      tokenFile,
      '--automation-read-root',
      this.paths.handoffDir,
      '--automation-write-root',
      this.paths.handoffDir
    ];
    let pid: number | null;
    try {
      const spawned = this.spawnImpl(status.path, args, { detached: true, stdio: 'ignore', windowsHide: false });
      pid = typeof spawned.pid === 'number' ? spawned.pid : null;
    } catch (error) {
      return { ok: false, reason: `无法启动 PhotoCraft：${error instanceof Error ? error.message : String(error)}` };
    }
    this.logger?.info('photocraft.instance_spawning', { instanceId, port, pid });
    const deadline = Date.now() + this.waitForInstanceMs;
    let lastError = '等待 PhotoCraft 控制端口超时';
    while (Date.now() < deadline && !this.disposed) {
      if (pid !== null && !this.isProcessAlive(pid)) {
        lastError = 'PhotoCraft 受管实例提前退出（可能不支持控制参数或启动失败）';
        break;
      }
      try {
        const client = this.clientFor(port, token);
        await client.connect();
        const info: InstanceInfo = { pid, port, tokenFile, instanceId, createdAt: this.nowIso() };
        this.writeInstance(info);
        this.logger?.info('photocraft.instance_ready', { instanceId, port });
        return { ok: true, client };
      } catch (error) {
        lastError = error instanceof Error ? error.message : '认证失败';
        this.dropClient();
        await sleep(350);
      }
    }
    this.dropClient();
    return { ok: false, reason: lastError };
  }

  // ---------- 开始编辑 ----------

  async beginEdit(input: PhotoCraftBeginInput): Promise<PhotoCraftBeginResult> {
    if (!input || typeof input !== 'object') throw new AppError('photocraft_invalid', '请求无效');
    const projectId = String(input.projectId ?? '').trim();
    const sourceNodeId = String(input.sourceNodeId ?? '').trim();
    if (!projectId || !sourceNodeId) throw new AppError('photocraft_invalid', '缺少项目或节点信息');
    const source = input.source;
    if (!source || (source.kind !== 'asset' && source.kind !== 'folder')) throw new AppError('photocraft_invalid', '缺少图片源');

    let sourceBytes: Buffer;
    let sourceAssetId: string | null = null;
    let sourceLabel: string | null = input.sourceLabel ?? null;
    let sourceFile: string | null = null;
    if (source.kind === 'asset') {
      const assetRow = this.assets.getRow(source.assetId);
      if (!assetRow) throw new AppError('asset_missing', '要编辑的素材不存在或已被清理');
      sourceAssetId = source.assetId;
      if (!sourceLabel) sourceLabel = assetRow.original_name ?? null;
      // 生成结果保存在用户输出文件夹时，以该源文件为准，后续修改也写回同一文件
      if (assetRow.source_path && existsSync(assetRow.source_path)) {
        try {
          sourceBytes = await readFile(assetRow.source_path);
          sourceFile = assetRow.source_path;
        } catch {
          sourceBytes = await this.assets.readBytes(source.assetId);
        }
      } else {
        sourceBytes = await this.assets.readBytes(source.assetId);
      }
    } else {
      const file = await this.folders.readFile(source.folderId, source.relPath);
      sourceBytes = file.bytes;
      sourceLabel = sourceLabel ?? file.relPath;
    }

    const status = await this.status();
    if (status.status !== 'ready' || !status.path) {
      const code =
        status.status === 'not_installed'
          ? 'photocraft_not_installed'
          : status.status === 'incompatible'
            ? 'photocraft_incompatible'
            : 'photocraft_invalid';
      throw new AppError(code, status.message);
    }

    const sessionId = makeId('eds', 14);
    const relDir = `sessions/${sessionId}`;
    const absDir = path.join(this.paths.handoffDir, 'sessions', sessionId);
    await mkdir(path.join(absDir, 'outbox'), { recursive: true });

    // 源图统一转成 PNG 放入 handoff，绝不修改素材库中的原素材
    let png: { bytes: Buffer; width: number; height: number };
    try {
      png = await convertToPng(sourceBytes);
    } catch {
      throw new AppError('photocraft_source_invalid', '源图片无法转换为 PNG，可能文件已损坏');
    }
    const sourceAbs = path.join(absDir, 'source.png');
    const tmpAbs = path.join(absDir, 'source.png.tmp');
    await writeFile(tmpAbs, png.bytes);
    await rename(tmpAbs, sourceAbs);
    const hash = sha256Hex(png.bytes);
    const now = this.nowIso();
    this.db
      .prepare(
        `INSERT INTO edit_sessions (id, project_id, source_node_id, source_asset_id, source_label, result_node_id, source_file, handoff_rel_dir, status, mode, managed_doc_path, last_version, last_hash, versions_json, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'editing', 'managed', ?, 0, ?, '[]', NULL, ?, ?)`
      )
      .run(sessionId, projectId, sourceNodeId, sourceAssetId, sourceLabel, sourceFile, relDir, `${relDir}/source.png`, hash, now, now);

    this.startSessionWatcher(sessionId);
    const relSource = `${relDir}/source.png`;

    // 优先受管实例 + 控制协议
    const managed = await this.ensureManaged();
    if (managed.ok) {
      const client = managed.client;
      try {
        let alreadyOpen = false;
        try {
          const list = await client.sessionList();
          alreadyOpen = extractSessionsFromList(list).some((entry) => (entry.path ?? '').replace(/\\/g, '/').includes(`${relDir}/`));
        } catch {
          alreadyOpen = false;
        }
        if (!alreadyOpen) await client.appOpen(relSource);
        try {
          await client.uiFocus();
        } catch {
          // 聚焦失败不影响打开
        }
        this.updateSession(sessionId, { status: 'editing', mode: 'managed', managed_doc_path: relSource, last_error: null });
        return {
          session: this.rowToSession(this.requireSession(sessionId)),
          message: '已在 PhotoCraft 打开。在 PhotoCraft 中保存后会自动同步回画布；也可以随时点击「取回最新版本」。'
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger?.warn('photocraft.managed_open_failed', { sessionId, reason });
        this.updateSession(sessionId, { last_error: `受管实例打开失败：${reason}` });
        // 继续尝试降级路径
      }
    } else {
      this.logger?.warn('photocraft.managed_unavailable', { sessionId, reason: managed.reason });
      this.updateSession(sessionId, { last_error: managed.reason });
    }

    // 降级：用系统 Shell 方式直接打开 handoff 中的 source.png，依赖文件监听回传
    try {
      this.spawnImpl(status.path, [sourceAbs], { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.updateSession(sessionId, { status: 'error', mode: 'degraded', managed_doc_path: null, last_error: `无法启动 PhotoCraft：${message}` });
      throw new AppError('photocraft_launch_failed', `无法启动 PhotoCraft：${message}`);
    }
    this.updateSession(sessionId, { status: 'degraded', mode: 'degraded', managed_doc_path: null });
    return {
      session: this.rowToSession(this.requireSession(sessionId)),
      message: '控制通道不可用，已直接打开文件：在 PhotoCraft 中保存后会自动同步；此模式下「取回最新版本」不可用，请用 Ctrl+S 保存或另存后拖回画布。'
    };
  }

  // ---------- 监听与版本入库 ----------

  private sessionAbsDir(sessionId: string): string {
    return path.join(this.paths.handoffDir, 'sessions', sessionId);
  }

  /** 把 PhotoCraft 产生的新版本字节写回用户输出文件夹中的源文件（尽量保持原扩展名与原子替换）。 */
  private async writeBackSourceFile(sourceFile: string, bytes: Uint8Array): Promise<void> {
    const ext = path.extname(sourceFile).toLowerCase() || '.png';
    const encoded = await convertImageToExtension(bytes, ext);
    await mkdir(path.dirname(sourceFile), { recursive: true });
    const tmp = `${sourceFile}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, encoded);
      try {
        await rename(tmp, sourceFile);
      } catch {
        // Windows 上目标被 PhotoCraft 占用时 rename 可能失败：退化为直接覆盖写入
        await writeFile(sourceFile, encoded);
        await unlink(tmp).catch(() => undefined);
      }
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  private recoverWatchers(): void {
    const rows = this.db.prepare("SELECT * FROM edit_sessions WHERE status IN ('editing', 'degraded')").all() as unknown as SessionRow[];
    for (const row of rows) {
      if (existsSync(this.sessionAbsDir(row.id))) this.startSessionWatcher(row.id);
    }
  }

  private startSessionWatcher(sessionId: string): void {
    if (!this.watchEnabled || this.watchers.has(sessionId)) return;
    const absDir = this.sessionAbsDir(sessionId);
    if (!existsSync(absDir)) return;
    try {
      const watcher = chokidar.watch(absDir, {
        ignoreInitial: true,
        depth: 2,
        awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
        ignored: (watchedPath: string) => {
          const base = path.basename(watchedPath);
          return base.startsWith('.') || base.endsWith('.tmp') || base.startsWith('~');
        }
      });
      watcher.on('add', (changedPath: string) => this.scheduleSessionFile(sessionId, changedPath));
      watcher.on('change', (changedPath: string) => this.scheduleSessionFile(sessionId, changedPath));
      // 监听就绪后扫描一次会话目录，补齐监听启动前/启动期间已经写出的文件（例如应用重启后的会话恢复）
      watcher.on('ready', () => {
        if (this.watchers.get(sessionId) === watcher) void this.sweepSessionDir(sessionId);
      });
      watcher.on('error', (error: unknown) => {
        this.logger?.warn('photocraft.watch_error', { sessionId, message: error instanceof Error ? error.message : String(error) });
      });
      this.watchers.set(sessionId, watcher);
    } catch (error) {
      this.logger?.warn('photocraft.watch_failed', { sessionId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** 扫描会话目录（根目录与 outbox）中已有的受支持图片文件，逐个走稳定化 + 哈希去重 + 入库流程。 */
  private async sweepSessionDir(sessionId: string): Promise<void> {
    const absDir = this.sessionAbsDir(sessionId);
    const candidates: string[] = [];
    const collect = async (dir: string, depth: number): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'outbox' && depth === 0) await collect(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        if (entry.name.startsWith('.') || entry.name.startsWith('~') || entry.name.endsWith('.tmp')) continue;
        if (SUPPORTED_RESULT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) candidates.push(full);
      }
    };
    await collect(absDir, 0);
    for (const file of candidates) {
      try {
        await this.processSessionFile(sessionId, file);
      } catch (error) {
        this.logger?.warn('photocraft.sweep_failed', { sessionId, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private scheduleSessionFile(sessionId: string, absPath: string): void {
    const base = path.basename(absPath);
    if (!SUPPORTED_RESULT_EXTENSIONS.has(path.extname(absPath).toLowerCase())) {
      if (path.extname(absPath).toLowerCase() === '.psd') {
        this.logger?.info('photocraft.psd_ignored', { sessionId });
      }
      return;
    }
    if (base.startsWith('.')) return;
    let pending = this.pendingFiles.get(sessionId);
    if (!pending) {
      pending = new Set<string>();
      this.pendingFiles.set(sessionId, pending);
    }
    pending.add(absPath);
    const existing = this.fileTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.fileTimers.delete(sessionId);
      const files = [...(this.pendingFiles.get(sessionId) ?? [])];
      this.pendingFiles.delete(sessionId);
      void (async () => {
        for (const file of files) {
          try {
            await this.processSessionFile(sessionId, file);
          } catch (error) {
            this.logger?.warn('photocraft.watch_process_failed', { sessionId, message: error instanceof Error ? error.message : String(error) });
          }
        }
      })();
    }, 500);
    this.fileTimers.set(sessionId, timer);
  }

  private async waitForStableFile(absPath: string): Promise<Buffer | null> {
    let previous: { size: number; mtimeMs: number } | null = null;
    for (let i = 0; i < 12; i += 1) {
      try {
        const info = await stat(absPath);
        if (info.isFile() && info.size > 0) {
          if (previous && previous.size === info.size && previous.mtimeMs === info.mtimeMs) {
            return await readFile(absPath);
          }
          previous = { size: info.size, mtimeMs: info.mtimeMs };
          if (i === 0) {
            // 初次见到文件：再等一轮确认大小已稳定
            await sleep(200);
            continue;
          }
          await sleep(150);
          continue;
        }
      } catch {
        return null;
      }
      await sleep(150);
    }
    return null;
  }

  /**
   * 处理会话目录中的候选结果文件：等待稳定 → 完整解码校验 → 哈希去重 → 入素材库 → 追加版本 → 通知前端。
   * 同一内容被监听与手动取回同时发现时，以 SHA-256 去重，不产生重复版本。
   */
  private async processSessionFile(
    sessionId: string,
    absPath: string,
    viaHint?: 'sync' | 'pull'
  ): Promise<{ added: boolean; session: PhotoCraftSession; version?: ImageVersion } | null> {
    const runningKey = `${sessionId}:${absPath}`;
    if (this.processing.has(runningKey)) {
      await this.processing.get(runningKey)?.catch(() => undefined);
    }
    const task = this.doSyncFile(sessionId, absPath, viaHint);
    this.processing.set(runningKey, task);
    try {
      return await task;
    } finally {
      this.processing.delete(runningKey);
    }
  }

  private async doSyncFile(
    sessionId: string,
    absPath: string,
    viaHint?: 'sync' | 'pull'
  ): Promise<{ added: boolean; session: PhotoCraftSession; version?: ImageVersion } | null> {
    const row = this.sessionRow(sessionId);
    if (!row || row.status === 'closed') return null;
    const absDir = this.sessionAbsDir(sessionId);
    const rel = relativePosix(absDir, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const ext = path.extname(absPath).toLowerCase();
    if (!SUPPORTED_RESULT_EXTENSIONS.has(ext)) return null;

    const bytes = await this.waitForStableFile(absPath);
    if (!bytes) return { added: false, session: this.rowToSession(this.requireSession(sessionId)) };
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ASSET_BYTES) {
      this.logger?.warn('photocraft.file_skipped', { sessionId, bytes: bytes.byteLength });
      return { added: false, session: this.rowToSession(this.requireSession(sessionId)) };
    }
    const decodable = await verifyDecodable(bytes);
    if (!decodable) {
      // 可能仍在写入或已损坏：交给下一次事件或手动取回
      this.logger?.info('photocraft.file_not_decodable_yet', { sessionId, rel });
      return { added: false, session: this.rowToSession(this.requireSession(sessionId)) };
    }
    const hash = sha256Hex(bytes);
    if (hash === row.last_hash) {
      return { added: false, session: this.rowToSession(row) };
    }
    const via: 'sync' | 'pull' = viaHint ?? (rel.startsWith('outbox/') || path.basename(absPath).startsWith('pull-') ? 'pull' : 'sync');
    let asset;
    try {
      asset = await this.assets.ingestBytes(bytes, { sourceKind: 'photocraft-edit', originalName: `${sessionId}-${path.basename(absPath)}` });
    } catch (error) {
      this.logger?.warn('photocraft.ingest_failed', { sessionId, message: error instanceof Error ? error.message : String(error) });
      return { added: false, session: this.rowToSession(this.requireSession(sessionId)) };
    }
    // 重新读取会话，避免并发地把同一内容登记两次
    const fresh = this.requireSession(sessionId);
    if (fresh.last_hash === hash) return { added: false, session: this.rowToSession(fresh) };
    let versions: ImageVersion[] = [];
    try {
      const parsed = JSON.parse(fresh.versions_json);
      if (Array.isArray(parsed)) versions = parsed;
    } catch {
      versions = [];
    }
    if (versions.some((version) => version.assetId === asset.id)) {
      this.updateSession(sessionId, { last_hash: hash });
      return { added: false, session: this.rowToSession(this.requireSession(sessionId)) };
    }
    const version: ImageVersion = {
      id: makeId('ver', 10),
      assetId: asset.id,
      createdAt: this.nowIso(),
      source: via === 'pull' ? 'photocraft-pull' : 'photocraft-sync',
      sessionId,
      label: `PhotoCraft 修改 v${versions.length + 1}`
    };
    versions.push(version);
    const updated = this.updateSession(sessionId, {
      versions_json: JSON.stringify(versions),
      last_version: versions.length,
      last_hash: hash,
      last_error: null,
      status: fresh.status === 'error' ? 'editing' : fresh.status
    });
    // 源文件来自用户输出文件夹时：把新版本写回同一文件，并让新素材继续指向它
    if (fresh.source_file) {
      this.assets.setSourcePath(asset.id, fresh.source_file);
      try {
        await this.writeBackSourceFile(fresh.source_file, bytes);
      } catch (error) {
        this.logger?.warn('photocraft.writeback_failed', { sessionId, message: error instanceof Error ? error.message : String(error) });
      }
    }
    const session = this.rowToSession(updated);
    const event: PhotoCraftVersionEvent = {
      session,
      version,
      via,
      width: asset.width,
      height: asset.height,
      url: assetUrl(asset.id),
      thumbUrl: assetThumbUrl(asset.id)
    };
    this.events.emit(EV.photocraftVersion, event);
    // outbox 导出副本已入库为版本，及时删除避免 handoff 目录无限增长
    if (rel.startsWith('outbox/')) {
      await unlink(absPath).catch(() => undefined);
    }
    this.logger?.info('photocraft.version_added', { sessionId, version: versions.length, via, width: asset.width, height: asset.height });
    return { added: true, session, version };
  }

  /** 手动取回：确认活动文档属于本会话 → app.save 到 outbox → 读取新文件入素材库并追加版本。 */
  async pullLatest(input: PhotoCraftPullInput): Promise<{ session: PhotoCraftSession; added: boolean }> {
    const sessionId = typeof input === 'string' ? input : input?.sessionId;
    const row = this.requireSession(sessionId);
    if (row.mode !== 'managed') {
      throw new AppError(
        'photocraft_degraded',
        '当前为直接打开模式，「取回最新版本」不可用。请在 PhotoCraft 中按 Ctrl+S 保存，或另存后拖回画布。'
      );
    }
    const managed = await this.ensureManaged();
    if (!managed.ok) {
      throw new AppError('photocraft_control_unavailable', `无法连接 PhotoCraft 控制通道：${managed.reason}。请在 PhotoCraft 中按 Ctrl+S 保存。`);
    }
    const client = managed.client;
    let list: unknown;
    try {
      list = await client.sessionList();
    } catch (error) {
      throw new AppError('photocraft_control_failed', `读取 PhotoCraft 会话列表失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const activePath = findActiveSessionPath(list);
    const normalizedActive = (activePath ?? '').replace(/\\/g, '/');
    if (!normalizedActive || !normalizedActive.includes(`sessions/${sessionId}/`)) {
      throw new AppError(
        'photocraft_not_active',
        'PhotoCraft 当前活动文档不是本会话的图片。请先在 PhotoCraft 中切回本会话的标签页，再点击「取回最新版本」。'
      );
    }
    try {
      await client.uiFocus();
    } catch {
      // 聚焦失败不阻塞导出
    }
    const freshRow = this.requireSession(sessionId);
    let versionsLength = 0;
    try {
      const parsed = JSON.parse(freshRow.versions_json);
      if (Array.isArray(parsed)) versionsLength = parsed.length;
    } catch {
      versionsLength = 0;
    }
    const relOut = `${freshRow.handoff_rel_dir}/outbox/pull-${versionsLength + 1}-${Date.now()}.png`;
    const absOut = path.join(this.paths.handoffDir, ...relOut.split('/'));
    await mkdir(path.dirname(absOut), { recursive: true });
    try {
      await client.appSave(relOut);
    } catch (error) {
      if (error instanceof ControlError) {
        if (error.code === 'ambiguous' || (error.code === 'timeout' && error.ambiguous)) {
          throw new AppError('photocraft_ambiguous', '已向 PhotoCraft 发送取回请求，但未收到确认。请稍候再点一次「取回最新版本」。');
        }
        throw new AppError('photocraft_pull_failed', `取回失败：${error.message}`);
      }
      throw new AppError('photocraft_pull_failed', '取回失败：未知错误');
    }
    // 等待 app.save 写出文件并稳定
    const deadline = Date.now() + this.pullWaitMs;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const info = await stat(absOut);
        if (info.isFile() && info.size > 0) {
          await sleep(200);
          const again = await stat(absOut);
          if (again.size === info.size && again.mtimeMs === info.mtimeMs) {
            ready = true;
            break;
          }
        }
      } catch {
        // 还没写出来
      }
      await sleep(150);
    }
    if (!ready) {
      throw new AppError('photocraft_pull_timeout', '等待 PhotoCraft 导出文件超时。请重试，或在 PhotoCraft 中另存后把图片拖回画布。');
    }
    const result = await this.processSessionFile(sessionId, absOut, 'pull');
    if (!result) throw new AppError('photocraft_pull_failed', '取回的文件无法读取');
    return { session: result.session, added: result.added };
  }

  bindResult(input: PhotoCraftBindInput): PhotoCraftSession {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
    const resultNodeId = typeof input?.resultNodeId === 'string' ? input.resultNodeId.trim() : '';
    this.requireSession(sessionId);
    if (!resultNodeId) throw new AppError('photocraft_invalid', '缺少结果节点 id');
    const updated = this.updateSession(sessionId, { result_node_id: resultNodeId });
    return this.rowToSession(updated);
  }

  listSessions(projectId?: string): PhotoCraftSession[] {
    const rows = projectId
      ? (this.db.prepare('SELECT * FROM edit_sessions WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as unknown as SessionRow[])
      : (this.db.prepare('SELECT * FROM edit_sessions ORDER BY updated_at DESC').all() as unknown as SessionRow[]);
    return rows.map((row) => this.rowToSession(row));
  }

  getSession(sessionId: string): PhotoCraftSession {
    return this.rowToSession(this.requireSession(sessionId));
  }

  dispose(): void {
    this.disposed = true;
    for (const watcher of this.watchers.values()) {
      void watcher.close().catch(() => undefined);
    }
    this.watchers.clear();
    for (const timer of this.fileTimers.values()) clearTimeout(timer);
    this.fileTimers.clear();
    this.pendingFiles.clear();
    // 只关闭控制连接，不结束受管 PhotoCraft 进程
    this.dropClient();
  }
}

// 供测试使用的辅助：定位会话 handoff 目录
export function createHandoffProbe(paths: WorkspacePaths, sessionId: string): { sourcePath: string; outboxDir: string } {
  const dir = path.join(paths.handoffDir, 'sessions', sessionId);
  return { sourcePath: path.join(dir, 'source.png'), outboxDir: path.join(dir, 'outbox') };
}
