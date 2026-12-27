import { convertToPng, guessMimeFromName } from '../assets/imageCodec';
import { assetThumbUrl, assetUrl } from '../assets/urls';
import type { AssetStore } from '../assets/assetStore';
import type { Db } from '../db/database';
import { EV, type GenerationError, type GenerationJob, type GenerationOutput, type GenerationParams, type GenerationReference, type GenerationStartInput, type GenerationStatus } from '../../shared/api';
import { AppError } from '../errors';
import type { EventSink } from '../events';
import type { FolderService } from '../folders/folderService';
import { makeId } from '../ids';
import type { Logger } from '../logger';
import type { ProviderService } from '../providers/providerService';
import { generateWithOpenAiCompatible, ProviderError, type ProviderReferenceInput } from './openaiProvider';
import { saveGeneratedOutput } from './outputFolder';

interface SnapshotRef {
  assetId: string;
  mime: string;
  fileName: string;
}

interface StoredRequest {
  model: string;
  prompt: string;
  params: GenerationParams;
  references: GenerationReference[];
  snapshots: SnapshotRef[];
  providerName: string;
}

interface StoredOutput {
  assetId: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  savedPath?: string | null;
}

interface JobRow {
  id: string;
  project_id: string;
  node_id: string;
  provider_id: string;
  provider_name: string;
  request_json: string;
  status: string;
  error_json: string | null;
  outputs_json: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface GenerationServiceDeps {
  db: Db;
  assets: AssetStore;
  providers: ProviderService;
  folders: FolderService;
  events: EventSink;
  logger?: Logger;
  getConcurrency?: () => number;
  getOutputDir?: () => string | null;
  now?: () => Date;
  providerImpl?: typeof generateWithOpenAiCompatible;
  /** 启动时自动恢复 queued 任务（默认 true） */
  autoRecover?: boolean;
}

const ACTIVE_STATUSES: GenerationStatus[] = ['preparing', 'submitting', 'running', 'downloading'];
const TERMINAL_STATUSES: GenerationStatus[] = ['succeeded', 'failed', 'canceled', 'interrupted'];
const UPLOADABLE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_TOTAL_REFERENCE_BYTES = 60 * 1024 * 1024;
const MAX_PROMPT_LENGTH = 8000;

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/**
 * 图片生成队列（后端任务队列）：
 * - 提交前固化输入：提示词快照、参考图素材快照（内容寻址）、模型与参数、渠道 id；
 * - 状态机：queued → preparing → submitting → running → downloading → succeeded / failed / canceled / interrupted；
 * - 应用重启时，尚未提交的 queued 任务继续执行；已提交/运行中的任务统一标记为 interrupted，不自动重发。
 */
export class GenerationService {
  private readonly queue: string[] = [];
  private running = 0;
  private readonly cancelFlags = new Map<string, { cancelled: boolean; controller: AbortController }>();
  private readonly cache = new Map<string, GenerationJob>();
  private readonly idleWaiters: Array<() => void> = [];
  private disposed = false;
  private readonly now: () => Date;
  private readonly providerImpl: typeof generateWithOpenAiCompatible;

  constructor(private readonly deps: GenerationServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.providerImpl = deps.providerImpl ?? generateWithOpenAiCompatible;
    if (deps.autoRecover !== false) this.recoverOnStartup();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private rowById(jobId: string): JobRow | null {
    const row = this.deps.db.prepare('SELECT * FROM generation_jobs WHERE id = ?').get(jobId) as unknown as JobRow | undefined;
    return row ?? null;
  }

  private rowToJob(row: JobRow): GenerationJob {
    const request = parseJson<StoredRequest>(row.request_json, {
      model: '',
      prompt: '',
      params: {},
      references: [],
      snapshots: [],
      providerName: row.provider_name
    });
    const outputsRows = parseJson<StoredOutput[]>(row.outputs_json, []);
    const outputs: GenerationOutput[] = outputsRows.map((output) => ({
      ...output,
      savedPath: output.savedPath ?? null,
      url: assetUrl(output.assetId),
      thumbUrl: assetThumbUrl(output.assetId)
    }));
    const error = parseJson<GenerationError | null>(row.error_json, null);
    const job: GenerationJob = {
      id: row.id,
      projectId: row.project_id,
      nodeId: row.node_id,
      providerId: row.provider_id,
      providerName: row.provider_name || request.providerName || '',
      model: request.model,
      prompt: request.prompt,
      params: request.params,
      references: request.references,
      inputSnapshotAssetIds: request.snapshots.map((snapshot) => snapshot.assetId),
      outputAssetIds: outputs.map((output) => output.assetId),
      status: row.status as GenerationStatus,
      error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      outputs
    };
    return job;
  }

  private emitJob(job: GenerationJob): void {
    this.deps.events.emit(EV.generationUpdate, job);
  }

  private persistPatch(jobId: string, patch: Partial<Pick<GenerationJob, 'status' | 'error' | 'startedAt' | 'finishedAt' | 'outputs' | 'outputAssetIds'>>): GenerationJob {
    const current = this.cache.get(jobId) ?? this.get(jobId);
    const next: GenerationJob = { ...current, ...patch };
    const outputsJson = JSON.stringify(
      next.outputs.map((output): StoredOutput => ({
        assetId: output.assetId,
        mime: output.mime,
        width: output.width,
        height: output.height,
        bytes: output.bytes,
        savedPath: output.savedPath ?? null
      }))
    );
    this.deps.db
      .prepare('UPDATE generation_jobs SET status = ?, error_json = ?, outputs_json = ?, started_at = ?, finished_at = ? WHERE id = ?')
      .run(next.status, next.error ? JSON.stringify(next.error) : null, outputsJson, next.startedAt, next.finishedAt, jobId);
    next.outputAssetIds = next.outputs.map((output) => output.assetId);
    this.cache.set(jobId, next);
    this.emitJob(next);
    return next;
  }

  /**
   * 应用启动时调用（构造函数默认自动调用）：
   * 已提交/进行中的任务标记为 interrupted；queued 任务重新入队继续执行。
   */
  recoverOnStartup(): void {
    const nowIso = this.nowIso();
    const active = this.deps.db
      .prepare(`SELECT id FROM generation_jobs WHERE status IN ('preparing', 'submitting', 'running', 'downloading')`)
      .all() as unknown as Array<{ id: string }>;
    const interruptedError: GenerationError = {
      category: 'interrupted',
      message: '应用关闭时任务被中断，结果未知，请确认后再手动重试'
    };
    for (const row of active) {
      this.deps.db
        .prepare("UPDATE generation_jobs SET status = 'interrupted', error_json = ?, finished_at = ? WHERE id = ?")
        .run(JSON.stringify(interruptedError), nowIso, row.id);
    }
    const queued = this.deps.db
      .prepare("SELECT id FROM generation_jobs WHERE status = 'queued' ORDER BY created_at ASC")
      .all() as unknown as Array<{ id: string }>;
    for (const row of queued) {
      if (!this.queue.includes(row.id)) this.queue.push(row.id);
    }
    if (active.length > 0) this.deps.logger?.warn('generation.interrupted_on_startup', { count: active.length });
    if (queued.length > 0) this.deps.logger?.info('generation.requeued_on_startup', { count: queued.length });
    this.pump();
  }

  private getConcurrency(): number {
    try {
      const value = this.deps.getConcurrency?.() ?? 2;
      return Math.min(6, Math.max(1, Math.floor(value)));
    } catch {
      return 2;
    }
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.running < this.getConcurrency() && this.queue.length > 0) {
      const jobId = this.queue.shift() as string;
      const flag = this.cancelFlags.get(jobId);
      if (flag?.cancelled) continue;
      this.running += 1;
      void this.runJob(jobId)
        .catch((error) => {
          this.deps.logger?.error('generation.run_unexpected', { jobId, message: error instanceof Error ? error.message : String(error) });
        })
        .finally(() => {
          this.running -= 1;
          this.cancelFlags.delete(jobId);
          this.pump();
          this.notifyIdleIfNeeded();
        });
    }
  }

  private notifyIdleIfNeeded(): void {
    if (this.running === 0 && this.queue.length === 0) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }

  async waitForIdle(timeoutMs = 20_000): Promise<void> {
    if (this.running === 0 && this.queue.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待生成队列空闲超时')), timeoutMs);
      this.idleWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  // ---------- 提交 ----------

  private async snapshotReferences(references: GenerationReference[]): Promise<SnapshotRef[]> {
    const snapshots: SnapshotRef[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < references.length; index += 1) {
      const ref = references[index] as GenerationReference;
      let bytes: Buffer | Uint8Array;
      let originalName: string | null;
      if (ref.kind === 'asset') {
        if (!this.deps.assets.getRow(ref.assetId)) throw new AppError('reference_invalid', '参考图素材不存在或已被清理');
        bytes = await this.deps.assets.readBytes(ref.assetId);
        originalName = `ref-${index + 1}`;
      } else if (ref.kind === 'folder') {
        const file = await this.deps.folders.readFile(ref.folderId, ref.relPath);
        bytes = file.bytes;
        originalName = file.relPath;
      } else {
        throw new AppError('reference_invalid', '参考图来源无效');
      }
      let snapshot;
      try {
        snapshot = await this.deps.assets.ingestBytes(bytes, { sourceKind: 'generation-input', originalName });
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('reference_invalid', '参考图无法读取或不是有效图片');
      }
      const key = `${snapshot.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const baseName = (originalName ?? `ref-${index + 1}`).split(/[\\/]/).pop() ?? `ref-${index + 1}`;
      const ext = baseName.includes('.') ? baseName.slice(baseName.lastIndexOf('.') + 1).toLowerCase() : 'png';
      snapshots.push({
        assetId: snapshot.id,
        mime: snapshot.mime,
        fileName: `ref-${snapshots.length + 1}.${/^[a-z0-9]{2,5}$/.test(ext) ? ext : 'png'}`
      });
    }
    return snapshots;
  }

  async start(input: GenerationStartInput): Promise<GenerationJob> {
    if (!input || typeof input !== 'object') throw new AppError('generation_invalid', '生成请求无效');
    const projectId = String(input.projectId ?? '').trim();
    const nodeId = String(input.nodeId ?? '').trim();
    const providerId = String(input.providerId ?? '').trim();
    if (!projectId || !nodeId) throw new AppError('generation_invalid', '缺少项目或节点信息');
    if (!providerId) throw new AppError('generation_no_provider', '请先在右侧检查器中选择模型渠道');
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new AppError('generation_missing_prompt', '请先填写提示词，或连接一个提示词节点');
    if (prompt.length > MAX_PROMPT_LENGTH) throw new AppError('generation_invalid', '提示词过长');
    const model = String(input.model ?? '').trim();
    if (!model) throw new AppError('generation_no_model', '请先选择或填写模型名称');

    const provider = this.deps.providers.getWithKey(providerId);
    if (!provider.apiKey) throw new AppError('config_missing_key', '当前渠道还没有配置 API Key，请到「设置 → 模型渠道」填写');
    const caps = provider.record.capabilities;
    const references = Array.isArray(input.references) ? input.references : [];
    if (references.length > 0 && !caps.supportsEdit) {
      throw new AppError('capability_unsupported', '当前渠道未开启「图生图 / 参考图编辑」，请到渠道设置中开启或断开参考图连接');
    }
    if (references.length > caps.maxReferenceImages) {
      throw new AppError('references_too_many', `当前渠道最多支持 ${caps.maxReferenceImages} 张参考图，当前选择了 ${references.length} 张`);
    }
    const size = input.params?.size?.trim() || caps.sizes[0] || '1024x1024';
    if (caps.sizes.length > 0 && input.params?.size && !caps.sizes.includes(input.params.size)) {
      throw new AppError('generation_invalid', `当前渠道不支持尺寸 ${input.params.size}`);
    }
    const quality = input.params?.quality?.trim() || undefined;
    if (quality && caps.qualities.length > 0 && !caps.qualities.includes(quality)) {
      throw new AppError('generation_invalid', `当前渠道不支持画质选项 ${quality}`);
    }
    const requestedN = Math.floor(Number(input.params?.n ?? 1));
    const n = Math.min(caps.maxImagesPerRequest || 4, Math.max(1, Number.isFinite(requestedN) ? requestedN : 1));
    const params: GenerationParams = { size, n };
    if (quality) params.quality = quality;

    const snapshots = await this.snapshotReferences(references);
    const request: StoredRequest = {
      model,
      prompt,
      params,
      references,
      snapshots,
      providerName: provider.record.name
    };
    const jobId = makeId('gen', 16);
    const createdAt = this.nowIso();
    this.deps.db
      .prepare(
        `INSERT INTO generation_jobs (id, project_id, node_id, provider_id, provider_name, request_json, status, error_json, outputs_json, created_at, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, '[]', ?, NULL, NULL)`
      )
      .run(jobId, projectId, nodeId, providerId, provider.record.name, JSON.stringify(request), createdAt);
    const job = this.get(jobId);
    this.deps.logger?.info('generation.queued', { jobId, projectId, nodeId, providerId, model, references: snapshots.length, n });
    this.queue.push(jobId);
    this.pump();
    return job;
  }

  // ---------- 执行 ----------

  private errorToGenerationError(error: unknown): GenerationError {
    if (error instanceof ProviderError) {
      const out: GenerationError = { category: error.category, message: error.message };
      if (error.status !== undefined) out.status = error.status;
      if (error.detail) out.detail = error.detail;
      return out;
    }
    if (error instanceof AppError) {
      const category: GenerationError['category'] =
        error.code === 'config_missing_key' || error.code === 'provider_not_found' || error.code === 'asset_missing'
          ? 'config'
          : error.code.startsWith('asset_') || error.code.startsWith('storage')
            ? 'storage'
            : 'unknown';
      return { category, message: error.message, detail: error.detail };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { category: 'unknown', message: message.slice(0, 300) };
  }

  private async runJob(jobId: string): Promise<void> {
    const flag = { cancelled: false, controller: new AbortController() };
    this.cancelFlags.set(jobId, flag);
    let job: GenerationJob;
    try {
      job = this.get(jobId);
    } catch {
      return;
    }
    if (job.status !== 'queued') return;
    try {
      this.persistPatch(jobId, { status: 'preparing', startedAt: this.nowIso(), error: null });
      const row = this.rowById(jobId);
      if (!row) return;
      const request = parseJson<StoredRequest>(row.request_json, {
        model: '',
        prompt: '',
        params: {},
        references: [],
        snapshots: [],
        providerName: row.provider_name
      });

      const provider = this.deps.providers.getWithKey(row.provider_id);
      if (!provider.apiKey) throw new AppError('config_missing_key', '当前渠道还没有配置 API Key，请到「设置 → 模型渠道」填写');

      const references: ProviderReferenceInput[] = [];
      let totalBytes = 0;
      for (const snapshot of request.snapshots) {
        const raw = await this.deps.assets.readBytes(snapshot.assetId);
        totalBytes += raw.byteLength;
        if (UPLOADABLE_MIMES.has(snapshot.mime)) {
          references.push({ bytes: raw, mime: snapshot.mime, fileName: snapshot.fileName });
        } else {
          const converted = await convertToPng(raw);
          const base = snapshot.fileName.replace(/\.[^.]+$/, '');
          references.push({ bytes: converted.bytes, mime: 'image/png', fileName: `${base}.png` });
        }
      }
      if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) {
        throw new AppError('generation_invalid', '参考图总大小超过 60 MiB 上限，请减少参考图数量');
      }
      if (flag.cancelled) {
        this.persistPatch(jobId, {
          status: 'canceled',
          error: { category: 'canceled', message: '已取消' },
          finishedAt: this.nowIso()
        });
        return;
      }

      const results = await this.providerImpl({
        baseUrl: provider.record.baseUrl,
        apiKey: provider.apiKey,
        model: request.model,
        prompt: request.prompt,
        params: request.params,
        references,
        signal: flag.controller.signal,
        onPhase: (phase) => {
          if (flag.cancelled) return;
          if (phase === 'submitting') this.persistPatch(jobId, { status: 'submitting' });
          else if (phase === 'running') this.persistPatch(jobId, { status: 'running' });
          else if (phase === 'downloading') this.persistPatch(jobId, { status: 'downloading' });
        }
      });

      if (flag.cancelled) {
        // 晚到结果不创建节点/不入库为输出
        this.persistPatch(jobId, {
          status: 'canceled',
          error: { category: 'canceled', message: '已取消（已提交给上游的请求可能仍会计费）' },
          finishedAt: this.nowIso()
        });
        return;
      }

      const outputs: GenerationOutput[] = [];
      const outputDir = this.deps.getOutputDir?.()?.trim() || null;
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index] as { bytes: Uint8Array };
        try {
          const asset = await this.deps.assets.ingestBytes(result.bytes, {
            sourceKind: 'generated',
            originalName: `generated-${index + 1}.png`
          });
          let savedPath: string | null = null;
          if (outputDir) {
            try {
              const ext = this.deps.assets.getRow(asset.id)?.ext;
              savedPath = await saveGeneratedOutput({
                dir: outputDir,
                bytes: result.bytes,
                ext,
                mime: asset.mime,
                jobId,
                index,
                now: this.now()
              });
              this.deps.assets.setSourcePath(asset.id, savedPath);
            } catch (error) {
              this.deps.logger?.warn('generation.output_save_failed', {
                jobId,
                index,
                message: error instanceof Error ? error.message : String(error)
              });
            }
          }
          outputs.push({
            assetId: asset.id,
            mime: asset.mime,
            width: asset.width,
            height: asset.height,
            bytes: asset.bytes,
            url: asset.url,
            thumbUrl: asset.thumbUrl,
            savedPath
          });
        } catch (error) {
          this.deps.logger?.warn('generation.output_ingest_failed', {
            jobId,
            index,
            message: error instanceof Error ? error.message : String(error)
          });
        }
      }
      if (outputs.length === 0) {
        this.persistPatch(jobId, {
          status: 'failed',
          error: { category: 'result_parse', message: '渠道返回的图片无法解析或写入素材库' },
          finishedAt: this.nowIso()
        });
        return;
      }
      this.persistPatch(jobId, {
        status: 'succeeded',
        outputs,
        error: null,
        finishedAt: this.nowIso()
      });
      this.deps.logger?.info('generation.succeeded', { jobId, outputs: outputs.length });
    } catch (error) {
      if (flag.cancelled || (error instanceof ProviderError && error.category === 'canceled')) {
        this.persistPatch(jobId, {
          status: 'canceled',
          error: { category: 'canceled', message: '已取消（已提交给上游的请求可能仍会计费）' },
          finishedAt: this.nowIso()
        });
      } else {
        const genError = this.errorToGenerationError(error);
        this.persistPatch(jobId, { status: 'failed', error: genError, finishedAt: this.nowIso() });
        this.deps.logger?.warn('generation.failed', { jobId, category: genError.category, status: genError.status });
      }
    }
  }

  // ---------- 取消 / 重试 / 查询 ----------

  cancel(jobId: string): GenerationJob {
    const job = this.get(jobId);
    if (TERMINAL_STATUSES.includes(job.status)) throw new AppError('job_finished', '任务已经结束，无法取消');
    const flag = this.cancelFlags.get(jobId);
    if (job.status === 'queued' && !flag) {
      const index = this.queue.indexOf(jobId);
      if (index >= 0) this.queue.splice(index, 1);
      return this.persistPatch(jobId, {
        status: 'canceled',
        error: { category: 'canceled', message: '已取消' },
        finishedAt: this.nowIso()
      });
    }
    if (flag) {
      flag.cancelled = true;
      flag.controller.abort();
    }
    return this.get(jobId);
  }

  retry(jobId: string): GenerationJob {
    const row = this.rowById(jobId);
    if (!row) throw new AppError('job_not_found', '生成任务不存在');
    const source = this.rowToJob(row);
    if (!TERMINAL_STATUSES.includes(source.status)) {
      throw new AppError('job_active', '任务仍在进行中，不能重复提交');
    }
    const newId = makeId('gen', 16);
    const createdAt = this.nowIso();
    this.deps.db
      .prepare(
        `INSERT INTO generation_jobs (id, project_id, node_id, provider_id, provider_name, request_json, status, error_json, outputs_json, created_at, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, '[]', ?, NULL, NULL)`
      )
      .run(newId, row.project_id, row.node_id, row.provider_id, row.provider_name, row.request_json, createdAt);
    const job = this.get(newId);
    this.queue.push(newId);
    this.pump();
    return job;
  }

  get(jobId: string): GenerationJob {
    if (typeof jobId !== 'string' || !jobId) throw new AppError('job_not_found', '生成任务不存在');
    const row = this.rowById(jobId);
    if (!row) throw new AppError('job_not_found', '生成任务不存在');
    const job = this.rowToJob(row);
    this.cache.set(jobId, job);
    return job;
  }

  list(projectId?: string, limit = 50): GenerationJob[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = projectId
      ? (this.deps.db.prepare('SELECT * FROM generation_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(projectId, safeLimit) as unknown as JobRow[])
      : (this.deps.db.prepare('SELECT * FROM generation_jobs ORDER BY created_at DESC LIMIT ?').all(safeLimit) as unknown as JobRow[]);
    return rows.map((row) => this.rowToJob(row));
  }

  /** 并发配置变更后重新检查队列。 */
  notifyConfigChanged(): void {
    this.pump();
  }

  dispose(): void {
    this.disposed = true;
    for (const flag of this.cancelFlags.values()) {
      flag.cancelled = true;
      flag.controller.abort();
    }
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

export { ACTIVE_STATUSES, guessMimeFromName };
