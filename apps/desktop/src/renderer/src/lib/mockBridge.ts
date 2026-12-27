import {
  addImageVersion,
  collectAssetIds,
  createEmptyDocument,
  newProjectId,
  parseProjectDocument,
  type ImageNode,
  type ImageVersion,
  type PromptPack,
  type ProjectDocument
} from '@canvas/canvas-core';
import { builtinPacks } from '@canvas/prompt-packs';
import {
  CH,
  EV,
  type AppErrorShape,
  type AssetRecord,
  type AssetSourceKind,
  type CanvasBridge,
  type Config,
  type CustomPrompt,
  type FolderDirectory,
  type FolderEntry,
  type FolderSource,
  type GenerationJob,
  type GenerationOutput,
  type GenerationStatus,
  type PhotoCraftSession,
  type PhotoCraftStatus,
  type ProjectBackup,
  type ProjectRecord,
  type PromptLibrary,
  type ProviderCapabilities,
  type ProviderRecord
} from '../../../shared/api';

/**
 * 浏览器演示 / Playwright 测试用的内存 Mock Bridge。
 * 只实现与主进程相同的 IPC 契约，方便在没有 Electron 的环境里跑通完整前端流程。
 * 数据（含示例图片的 SVG data URL）保存在 localStorage，与真实桌面端的数据目录完全无关。
 */

interface MockAsset {
  id: string;
  sha256: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  originalName: string | null;
  sourceKind: AssetSourceKind;
  sourcePath: string | null;
  createdAt: string;
  url: string;
  thumbUrl: string;
}

interface MockFolderEntryData {
  relPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  width: number;
  height: number;
  format: string;
  dataUrl: string;
}

interface MockFolder {
  id: string;
  path: string;
  recursive: boolean;
  createdAt: string;
  lastScanAt: string;
  entries: MockFolderEntryData[];
}

interface MockProject {
  record: ProjectRecord;
  saveCount: number;
  backups: Array<{ id: number; createdAt: string; reason: string; name: string; nodeCount: number; sizeBytes: number; document: ProjectDocument }>;
}

interface MockProvider {
  record: ProviderRecord;
  apiKey: string | null;
}

interface MockState {
  version: 2;
  counter: number;
  projects: MockProject[];
  assets: Record<string, MockAsset>;
  folders: MockFolder[];
  customPrompts: CustomPrompt[];
  importedPacks: PromptPack[];
  favorites: string[];
  providers: MockProvider[];
  jobs: GenerationJob[];
  sessions: PhotoCraftSession[];
  config: Config;
}

const STORAGE_KEY = 'canvas.mock.state.v2';
const MOCK_NOW = () => new Date().toISOString();
const MOCK_PHOTOCRAFT_PATH = 'C:\\Program Files\\PhotoCraft\\PhotoCraft.exe';
const MOCK_GENERATION_MS = 420;
const MOCK_AUTO_VERSION_MS = 650;
const MOCK_PULL_DELAY_MS = 60;

class MockError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

class ApiFailure extends Error {
  readonly shape: AppErrorShape;
  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.shape = detail ? { code, message, detail } : { code, message };
  }
}

// ---------- SVG 示例图片 ----------

function svgDataUrl(title: string, subtitle: string, width: number, height: number, hueA: number, hueB: number, variant = 0): string {
  const cx1 = 20 + ((variant * 17) % 40);
  const cy1 = 25 + ((variant * 11) % 30);
  const cx2 = 75 - ((variant * 13) % 35);
  const cy2 = 70 - ((variant * 7) % 30);
  const titleSize = Math.max(22, Math.round(Math.min(width, height) * 0.075));
  const subSize = Math.max(13, Math.round(titleSize * 0.48));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hueA} 62% 58%)"/>
      <stop offset="1" stop-color="hsl(${hueB} 55% 32%)"/>
    </linearGradient>
    <radialGradient id="glow" cx="${cx1}%" cy="${cy1}%" r="60%">
      <stop offset="0" stop-color="rgba(255,255,255,0.55)"/>
      <stop offset="1" stop-color="rgba(255,255,255,0)"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <circle cx="${(width * cx2) / 100}" cy="${(height * cy2) / 100}" r="${Math.min(width, height) * 0.3}" fill="rgba(255,255,255,0.12)"/>
  <circle cx="${(width * cx1) / 100}" cy="${(height * cy1) / 100}" r="${Math.min(width, height) * 0.22}" fill="rgba(14,20,30,0.18)"/>
  <rect width="${width}" height="${height}" fill="url(#glow)"/>
  <text x="${width / 2}" y="${height / 2 - titleSize * 0.1}" text-anchor="middle" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="${titleSize}" font-weight="700" fill="rgba(255,255,255,0.94)">${escapeXml(title)}</text>
  <text x="${width / 2}" y="${height / 2 + subSize * 1.5}" text-anchor="middle" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="${subSize}" fill="rgba(255,255,255,0.8)">${escapeXml(subtitle)}</text>
  <text x="${width - 18}" y="${height - 16}" text-anchor="end" font-family="Segoe UI, sans-serif" font-size="${Math.max(11, Math.round(subSize * 0.8))}" fill="rgba(255,255,255,0.55)">Canvas 演示图片 · ${width}×${height}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch] ?? ch);
}

function mockAssetId(counter: number): string {
  const hash = counter.toString(16).padStart(64, '0');
  return `sha256:${hash}`;
}

function mockColors(variant: number): [number, number] {
  const palette: Array<[number, number]> = [
    [24, 12],
    [198, 220],
    [280, 320],
    [152, 178],
    [40, 350],
    [210, 250],
    [96, 140],
    [330, 20]
  ];
  return palette[variant % palette.length] as [number, number];
}

const FOLDER_SEED: Array<{ relPath: string; width: number; height: number; format: string }> = [
  { relPath: 'looks/coat-01.jpg', width: 1024, height: 1536, format: 'jpeg' },
  { relPath: 'looks/coat-02.jpg', width: 1024, height: 1024, format: 'jpeg' },
  { relPath: 'looks/coat-03.jpg', width: 1536, height: 1024, format: 'jpeg' },
  { relPath: 'looks/hat-01.png', width: 1024, height: 1024, format: 'png' },
  { relPath: 'street/street-01.webp', width: 1024, height: 1536, format: 'webp' },
  { relPath: 'street/street-02.jpg', width: 1536, height: 1024, format: 'jpeg' },
  { relPath: 'studio/portrait-01.jpg', width: 1024, height: 1536, format: 'jpeg' },
  { relPath: 'studio/portrait-02.png', width: 1024, height: 1024, format: 'png' }
];

// ---------- 初始状态 ----------

function defaultConfig(): Config {
  return {
    theme: 'system',
    language: 'zh-CN',
    photoCraftPath: null,
    outputDir: null,
    retentionDays: 7,
    concurrency: 2,
    leftPanelWidth: 336,
    inspectorWidth: 312,
    lastProjectId: null,
    lastGeneration: { providerId: 'prov_demo', model: 'gpt-image-1', size: '1024x1024', n: 1 },
    window: { width: 1440, height: 900 }
  };
}

function seedProvider(): MockProvider {
  return {
    record: {
      id: 'prov_demo',
      name: '示例渠道（演示）',
      baseUrl: 'https://api.example.com/v1',
      models: ['gpt-image-1', 'gpt-image-1-mini', 'mock-image-1'],
      capabilities: {
        supportsEdit: true,
        maxReferenceImages: 4,
        sizes: ['1024x1024', '1024x1536', '1536x1024'],
        qualities: ['standard', 'high'],
        maxImagesPerRequest: 4
      },
      hasKey: true,
      keyHint: '••••demo',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z'
    },
    apiKey: 'sk-demo-only-in-mock'
  };
}

function freshState(): MockState {
  return {
    version: 2,
    counter: 1,
    projects: [],
    assets: {},
    folders: [],
    customPrompts: [],
    importedPacks: [],
    favorites: [],
    providers: [seedProvider()],
    jobs: [],
    sessions: [],
    config: defaultConfig()
  };
}

function loadState(): MockState {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as MockState;
        if (parsed && parsed.version === 2) {
          parsed.config = { ...defaultConfig(), ...(parsed.config ?? {}) };
          // 上次会话未结束的任务标记为已中断
          for (const job of parsed.jobs ?? []) {
            if (['preparing', 'submitting', 'running', 'downloading'].includes(job.status)) {
              job.status = 'interrupted';
              job.error = { category: 'interrupted', message: '应用关闭时任务被中断，结果未知，请确认后再手动重试' };
              job.finishedAt = MOCK_NOW();
            }
          }
          return parsed;
        }
      }
    }
  } catch {
    // 存储损坏时重置
  }
  return freshState();
}

function saveState(state: MockState): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 超出配额时忽略（演示模式）
  }
}

// ---------- Bridge 实现 ----------

let singleton: CanvasBridge | null = null;
let stateRef: MockState | null = null;
let clearTimersRef: (() => void) | null = null;

export function createMockBridge(): CanvasBridge {
  if (singleton) return singleton;
  const state = loadState();
  stateRef = state;
  clearTimersRef = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
  const listeners = new Map<string, Set<(payload: any) => void>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const persist = (): void => saveState(state);
  const nextId = (): number => {
    state.counter += 1;
    return state.counter;
  };
  const now = MOCK_NOW;

  const emit = (event: string, payload: unknown): void => {
    const set = listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch {
        // 忽略监听器错误
      }
    }
  };
  const later = (ms: number, fn: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  const addAsset = (input: { title: string; subtitle: string; width: number; height: number; variant: number; sourceKind: AssetSourceKind; originalName?: string | null; mime?: string; sourcePath?: string | null }): AssetRecord => {
    const id = mockAssetId(nextId());
    const [hueA, hueB] = mockColors(input.variant);
    const url = svgDataUrl(input.title, input.subtitle, input.width, input.height, hueA, hueB, input.variant);
    const asset: MockAsset = {
      id,
      sha256: id.slice('sha256:'.length),
      mime: input.mime ?? 'image/svg+xml',
      width: input.width,
      height: input.height,
      bytes: url.length,
      originalName: input.originalName ?? null,
      sourceKind: input.sourceKind,
      sourcePath: input.sourcePath ?? null,
      createdAt: now(),
      url,
      thumbUrl: url
    };
    state.assets[id] = asset;
    return asset;
  };

  const assetRecord = (asset: MockAsset): AssetRecord => ({ ...asset });

  const ensureAsset = (assetId: string): MockAsset => {
    const asset = state.assets[assetId];
    if (!asset) throw new ApiFailure('asset_missing', '素材不存在或已被清理');
    return asset;
  };

  const folderSource = (folder: MockFolder): FolderSource => ({
    id: folder.id,
    name: folder.path.split(/[\\/]/).filter(Boolean).pop() ?? folder.path,
    path: folder.path,
    pathCanonical: folder.path.toLowerCase(),
    recursive: folder.recursive,
    createdAt: folder.createdAt,
    lastScanAt: folder.lastScanAt,
    status: 'available',
    entryCount: folder.entries.length,
    okCount: folder.entries.length,
    missingCount: 0
  });

  const entryDto = (folder: MockFolder, entry: MockFolderEntryData): FolderEntry => ({
    folderId: folder.id,
    relPath: entry.relPath,
    name: entry.name,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    width: entry.width,
    height: entry.height,
    format: entry.format,
    status: 'ok',
    reason: null,
    thumbUrl: entry.dataUrl,
    fileUrl: entry.dataUrl
  });

  const mockPhotoCraftStatus = (): PhotoCraftStatus => ({
    status: 'ready',
    path: state.config.photoCraftPath ?? MOCK_PHOTOCRAFT_PATH,
    version: '0.24.6',
    source: state.config.photoCraftPath ? 'config' : 'common',
    message: state.config.photoCraftPath ? '已就绪（PhotoCraft 0.24.6 · 演示）' : '已检测到 PhotoCraft 0.24.6（演示模式）',
    controlNote: '演示模式：模拟 challenge 认证与文件回传，不代表真实 PhotoCraft 行为'
  });

  const projectRecord = (id: string): MockProject => {
    const found = state.projects.find((item) => item.record.id === id);
    if (!found) throw new ApiFailure('project_not_found', '项目不存在或已被删除');
    return found;
  };

  const upsertJob = (job: GenerationJob): void => {
    const index = state.jobs.findIndex((item) => item.id === job.id);
    if (index >= 0) state.jobs[index] = job;
    else state.jobs.unshift(job);
    persist();
    // 发出快照，避免后续状态变更影响监听器已收到的对象
    emit(EV.generationUpdate, structuredClone(job));
  };

  const runMockJob = (jobId: string): void => {
    const job = state.jobs.find((item) => item.id === jobId);
    if (!job) return;
    const steps: Array<{ at: number; status: GenerationStatus }> = [
      { at: 20, status: 'preparing' },
      { at: 70, status: 'submitting' },
      { at: 120, status: 'running' },
      { at: MOCK_GENERATION_MS - 90, status: 'downloading' }
    ];
    for (const step of steps) {
      later(step.at, () => {
        const current = state.jobs.find((item) => item.id === jobId);
        if (!current || current.status === 'canceled' || current.status === 'failed') return;
        current.status = step.status;
        if (!current.startedAt) current.startedAt = now();
        upsertJob(current);
      });
    }
    later(MOCK_GENERATION_MS, () => {
      const current = state.jobs.find((item) => item.id === jobId);
      if (!current || current.status === 'canceled' || current.status === 'failed') return;
      const [w, h] = (current.params.size ?? '1024x1024').split('x').map((part) => Number(part) || 1024);
      const n = Math.max(1, Math.min(4, current.params.n ?? 1));
      const outputs: GenerationOutput[] = [];
      for (let index = 0; index < n; index += 1) {
        const excerpt = current.prompt.replace(/\s+/g, ' ').slice(0, 16) || '生成结果';
        const savedPath = state.config.outputDir
          ? `${state.config.outputDir}\\generated-${current.id.slice(-6)}-${index + 1}.svg`
          : null;
        const asset = addAsset({
          title: excerpt,
          subtitle: `生成结果 ${index + 1} · ${current.model}`,
          width: w ?? 1024,
          height: h ?? 1024,
          variant: (state.counter + index) % 8,
          sourceKind: 'generated',
          originalName: `generated-${index + 1}.svg`,
          sourcePath: savedPath
        });
        outputs.push({ assetId: asset.id, mime: asset.mime, width: asset.width, height: asset.height, bytes: asset.bytes, url: asset.url, thumbUrl: asset.thumbUrl, savedPath });
      }
      current.outputs = outputs;
      current.outputAssetIds = outputs.map((output) => output.assetId);
      current.status = 'succeeded';
      current.error = null;
      current.finishedAt = now();
      upsertJob(current);
    });
  };

  const createVersion = (session: PhotoCraftSession, via: 'sync' | 'pull'): { session: PhotoCraftSession; version: ImageVersion; added: boolean } => {
    const existing = session.versions;
    const n = existing.length + 1;
    const asset = addAsset({
      title: `PhotoCraft 修改 v${n}`,
      subtitle: via === 'pull' ? '取回最新版本（演示）' : 'Ctrl+S 自动同步（演示）',
      width: 1024,
      height: 1024,
      variant: (state.counter + n * 3 + (via === 'pull' ? 2 : 0)) % 8,
      sourceKind: 'photocraft-edit',
      originalName: `${session.id}-v${n}.svg`,
      sourcePath: session.sourceFile ?? null
    });
    const version: ImageVersion = {
      id: `ver_mock_${nextId()}`,
      assetId: asset.id,
      createdAt: now(),
      source: via === 'pull' ? 'photocraft-pull' : 'photocraft-sync',
      sessionId: session.id,
      label: `PhotoCraft 修改 v${n}`
    };
    session.versions = [...existing, version];
    session.lastVersion = session.versions.length;
    session.updatedAt = now();
    persist();
    const event = {
      session: { ...session, versions: [...session.versions] },
      version,
      via,
      width: asset.width,
      height: asset.height,
      url: asset.url,
      thumbUrl: asset.thumbUrl
    };
    emit(EV.photocraftVersion, event);
    return { session: event.session, version, added: true };
  };

  const validFavoriteKey = (key: string): boolean => {
    if (state.customPrompts.some((prompt) => prompt.id === key)) return true;
    const sep = key.indexOf(':');
    if (sep <= 0) return false;
    const packId = key.slice(0, sep);
    const promptId = key.slice(sep + 1);
    const pack = [...builtinPacks, ...state.importedPacks].find((item) => item.id === packId);
    return Boolean(pack?.prompts.some((prompt) => prompt.id === promptId));
  };

  const fetchModels = (): string[] => ['gpt-image-1', 'gpt-image-1-mini', 'gpt-image-2', 'mock-image-1'];

  // ---------- 路由 ----------

  const handlers: Record<string, (payload: any) => any> = {
    // app & config
    [CH.appInfo]: () => ({
      name: 'Canvas',
      version: '0.1.0',
      platform: 'browser-mock',
      arch: 'mock',
      isElectron: false,
      dataDir: '浏览器本地存储（演示模式）',
      configDir: '—',
      logsDir: '—',
      handoffDir: '—',
      dbPath: 'localStorage://canvas.mock.state',
      configPath: '—',
      versions: { electron: null, chrome: typeof navigator !== 'undefined' ? navigator.userAgent : 'mock', node: '—' }
    }),
    [CH.appOpenPath]: () => true,
    [CH.appChooseDirectory]: () => {
      const index = state.folders.length;
      const names = ['looks', 'studio-refs', 'street-shots', 'product-shots'];
      return `C:\\Mock\\参考图\\${names[index % names.length]}`;
    },
    [CH.appChooseImageFiles]: () => {
      const n = nextId();
      return [`C:\\Mock\\图片\\sample-${n}.jpg`];
    },
    [CH.appChooseSavePath]: (payload: { defaultPath?: string }) => payload?.defaultPath ?? 'C:\\Mock\\导出\\canvas-export.canvas.zip',
    [CH.appChoosePromptPackFile]: () => 'C:\\Mock\\提示词包\\my-pack.json',
    [CH.appChoosePackageFile]: () => 'C:\\Mock\\导出\\canvas-project.canvas.zip',
    [CH.appChooseExecutable]: () => MOCK_PHOTOCRAFT_PATH,
    [CH.appFlushDone]: () => true,
    [CH.configGet]: () => structuredClone(state.config),
    [CH.configUpdate]: (payload: { patch: Partial<Config> }) => {
      const patch = payload?.patch ?? {};
      const next: Config = {
        ...state.config,
        ...patch,
        outputDir: patch.outputDir === null ? null : typeof patch.outputDir === 'string' && patch.outputDir.trim() ? patch.outputDir.trim() : state.config.outputDir,
        leftPanelWidth:
          typeof patch.leftPanelWidth === 'number'
            ? Math.min(640, Math.max(240, Math.round(patch.leftPanelWidth)))
            : state.config.leftPanelWidth,
        inspectorWidth:
          typeof patch.inspectorWidth === 'number'
            ? Math.min(640, Math.max(260, Math.round(patch.inspectorWidth)))
            : state.config.inspectorWidth,
        lastGeneration: { ...state.config.lastGeneration, ...(patch.lastGeneration ?? {}) },
        window: { ...state.config.window, ...(patch.window ?? {}) }
      };
      state.config = next;
      persist();
      return structuredClone(state.config);
    },

    // projects
    [CH.projectsList]: () =>
      [...state.projects]
        .sort((a, b) => (a.record.updatedAt < b.record.updatedAt ? 1 : -1))
        .map(({ record }) => ({
          id: record.id,
          name: record.name,
          nodeCount: record.document.nodes.length,
          assetCount: collectAssetIds(record.document).length,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          thumbnailAssetId: null,
          thumbnailUrl: null
        })),
    [CH.projectsCreate]: (name?: string) => {
      const finalName = (typeof name === 'string' && name.trim() ? name.trim() : '未命名项目').slice(0, 120);
      const document = createEmptyDocument(finalName, { id: newProjectId(), now: now() });
      const record: ProjectRecord = {
        id: document.id,
        name: document.name,
        document,
        revision: 1,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt
      };
      state.projects.push({ record, saveCount: 0, backups: [] });
      persist();
      return structuredClone(record);
    },
    [CH.projectsGet]: (id: string) => structuredClone(projectRecord(id).record),
    [CH.projectsSave]: (payload: { id: string; document: ProjectDocument; baseRevision: number; reason?: string }) => {
      const project = projectRecord(payload.id);
      if (project.record.revision !== payload.baseRevision) {
        throw new ApiFailure('revision_conflict', '项目已在其他位置被更新，当前修改未保存。请重新打开项目后再试。');
      }
      const parsed = parseProjectDocument(payload.document);
      const timestamp = now();
      const document: ProjectDocument = { ...parsed, updatedAt: timestamp };
      project.saveCount += 1;
      const backupCreated = project.saveCount === 1 || project.saveCount % 10 === 0;
      if (backupCreated) {
        project.backups.unshift({
          id: project.backups.length ? Math.max(...project.backups.map((b) => b.id)) + 1 : 1,
          createdAt: timestamp,
          reason: 'auto',
          name: document.name,
          nodeCount: document.nodes.length,
          sizeBytes: JSON.stringify(document).length,
          document
        });
        project.backups = project.backups.slice(0, 5);
      }
      project.record = {
        ...project.record,
        name: document.name,
        document,
        revision: project.record.revision + 1,
        updatedAt: timestamp
      };
      persist();
      return { id: payload.id, revision: project.record.revision, updatedAt: timestamp, backupCreated };
    },
    [CH.projectsRename]: (payload: { id: string; name: string }) => {
      const project = projectRecord(payload.id);
      const name = String(payload.name ?? '').trim().slice(0, 120);
      if (!name) throw new ApiFailure('project_invalid', '项目名称不能为空');
      const timestamp = now();
      project.record = {
        ...project.record,
        name,
        document: { ...project.record.document, name, updatedAt: timestamp },
        revision: project.record.revision + 1,
        updatedAt: timestamp
      };
      persist();
      return structuredClone(project.record);
    },
    [CH.projectsDelete]: (payload: { id: string; deleteExclusiveAssets?: boolean }) => {
      projectRecord(payload.id);
      state.projects = state.projects.filter((item) => item.record.id !== payload.id);
      if (state.config.lastProjectId === payload.id) state.config.lastProjectId = null;
      persist();
      return true;
    },
    [CH.projectsBackups]: (projectId: string): ProjectBackup[] => {
      const project = projectRecord(projectId);
      return project.backups.map(({ document: _doc, ...rest }) => ({ ...rest, projectId }));
    },
    [CH.projectsBackupNow]: (projectId: string): ProjectBackup[] => {
      const project = projectRecord(projectId);
      const id = project.backups.length ? Math.max(...project.backups.map((b) => b.id)) + 1 : 1;
      project.backups.unshift({
        id,
        createdAt: now(),
        reason: 'manual',
        name: project.record.name,
        nodeCount: project.record.document.nodes.length,
        sizeBytes: JSON.stringify(project.record.document).length,
        document: project.record.document
      });
      project.backups = project.backups.slice(0, 5);
      persist();
      return project.backups.map(({ document: _doc, ...rest }) => ({ ...rest, projectId }));
    },
    [CH.projectsRestoreBackup]: (backupId: number) => {
      for (const project of state.projects) {
        const backup = project.backups.find((item) => item.id === backupId);
        if (!backup) continue;
        const timestamp = now();
        const document = { ...backup.document, updatedAt: timestamp };
        project.record = { ...project.record, name: document.name, document, revision: project.record.revision + 1, updatedAt: timestamp };
        persist();
        return structuredClone(project.record);
      }
      throw new ApiFailure('backup_not_found', '备份不存在');
    },
    [CH.projectsExportPackage]: (payload: { projectId: string; destPath: string }) => {
      const project = projectRecord(payload.projectId);
      return { path: payload.destPath, assetCount: collectAssetIds(project.record.document).length, bytes: JSON.stringify(project.record.document).length };
    },
    [CH.projectsImportPackage]: (_payload: { path?: string }) => {
      // 演示模式：导入一个固定的示例项目
      const document = createEmptyDocument('导入的示例项目', { id: newProjectId(), now: now() });
      document.nodes = [
        {
          id: 'n_prompt_import',
          type: 'prompt',
          x: 0,
          y: 0,
          width: 300,
          height: 190,
          data: { text: '从项目包导入的示例提示词：窗边自然光人像，浅景深。', origin: { kind: 'import' } }
        },
        { id: 'n_folder_import', type: 'folder-ref', x: 0, y: 240, width: 340, height: 360, data: { folderId: 'external_1', selectedPaths: [], recursive: false } }
      ];
      const record: ProjectRecord = { id: document.id, name: document.name, document, revision: 1, createdAt: document.createdAt, updatedAt: document.updatedAt };
      state.projects.push({ record, saveCount: 0, backups: [] });
      persist();
      return { project: structuredClone(record), importedAssets: 0, missingAssets: 1 };
    },

    // assets
    [CH.assetsImportPaths]: (payload: { paths: string[]; sourceKind?: AssetSourceKind }) => {
      const paths = Array.isArray(payload?.paths) ? payload.paths : [];
      if (paths.length === 0) throw new ApiFailure('import_invalid', '没有选择图片');
      return paths.map((filePath, index) => {
        const name = filePath.split(/[\\/]/).pop() ?? `image-${index + 1}.jpg`;
        return assetRecord(
          addAsset({
            title: name.replace(/\.[^.]+$/, ''),
            subtitle: '导入的本地图片（演示）',
            width: 1024,
            height: index % 2 === 0 ? 1536 : 1024,
            variant: nextId() % 8,
            sourceKind: payload.sourceKind ?? 'upload',
            originalName: name
          })
        );
      });
    },
    [CH.assetsImportBuffer]: (payload: { originalName?: string | null }) => {
      return assetRecord(
        addAsset({
          title: payload?.originalName?.replace(/\.[^.]+$/, '') || '粘贴的图片',
          subtitle: '来自剪贴板（演示）',
          width: 1024,
          height: 1024,
          variant: nextId() % 8,
          sourceKind: 'paste',
          originalName: payload?.originalName ?? null
        })
      );
    },
    [CH.assetsGet]: (assetId: string) => assetRecord(ensureAsset(assetId)),
    [CH.assetsExportSave]: (payload: { assetId: string; destPath: string }) => {
      const asset = ensureAsset(payload.assetId);
      return { path: payload.destPath, bytes: asset.bytes };
    },
    [CH.assetsGc]: () => ({ scanned: Object.keys(state.assets).length, deletedAssets: 0, freedBytes: 0, keptReferenced: 0, keptRecent: 0 }),

    // folders
    [CH.foldersList]: () => state.folders.map(folderSource),
    [CH.foldersAdd]: (payload: { path: string; recursive?: boolean }) => {
      const canonical = String(payload.path ?? '').trim().toLowerCase();
      if (!canonical) throw new ApiFailure('folder_invalid', '请选择一个文件夹');
      const existing = state.folders.find((folder) => folder.path.toLowerCase() === canonical);
      if (existing) return folderSource(existing);
      const folder: MockFolder = {
        id: `fld_mock_${nextId()}`,
        path: String(payload.path),
        recursive: payload.recursive === true,
        createdAt: now(),
        lastScanAt: now(),
        entries: FOLDER_SEED.map((seed, index) => {
          const [hueA, hueB] = mockColors((state.counter + index) % 8);
          const fileName = seed.relPath.split('/').pop() ?? seed.relPath;
          return {
            relPath: seed.relPath,
            name: fileName,
            size: 420_000 + index * 51_000,
            mtimeMs: Date.now() - index * 60_000,
            width: seed.width,
            height: seed.height,
            format: seed.format,
            dataUrl: svgDataUrl(fileName.replace(/\.[^.]+$/, ''), '本地文件夹参考图（演示）', seed.width, seed.height, hueA, hueB, index)
          };
        })
      };
      state.folders.push(folder);
      persist();
      emit(EV.foldersChanged, { folderId: folder.id, added: folder.entries.length, updated: 0, removed: 0, reason: 'scan' });
      return folderSource(folder);
    },
    [CH.foldersRemove]: (folderId: string) => {
      state.folders = state.folders.filter((folder) => folder.id !== folderId);
      persist();
      return true;
    },
    [CH.foldersUpdate]: (payload: { folderId: string; recursive?: boolean }) => {
      const folder = state.folders.find((item) => item.id === payload.folderId);
      if (!folder) throw new ApiFailure('folder_not_found', '文件夹来源不存在或已被移除');
      if (payload.recursive !== undefined) folder.recursive = payload.recursive;
      folder.lastScanAt = now();
      persist();
      emit(EV.foldersChanged, { folderId: folder.id, added: 0, updated: 0, removed: 0, reason: 'manual' });
      return folderSource(folder);
    },
    [CH.foldersRescan]: (folderId: string) => {
      const folder = state.folders.find((item) => item.id === folderId);
      if (!folder) throw new ApiFailure('folder_not_found', '文件夹来源不存在或已被移除');
      folder.lastScanAt = now();
      persist();
      emit(EV.foldersChanged, { folderId: folder.id, added: 0, updated: 0, removed: 0, reason: 'manual' });
      return folderSource(folder);
    },
    [CH.foldersEntries]: (payload: { folderId: string; page?: number; pageSize?: number; query?: string; dir?: string }) => {
      const folder = state.folders.find((item) => item.id === payload.folderId);
      if (!folder) throw new ApiFailure('folder_not_found', '文件夹来源不存在或已被移除');
      const query = (payload.query ?? '').trim().toLowerCase();
      const navigating = payload.dir !== undefined;
      const dir = navigating ? String(payload.dir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
      const prefix = dir ? `${dir}/` : '';
      let filtered = folder.entries.filter((entry) => !query || entry.relPath.toLowerCase().includes(query) || entry.name.toLowerCase().includes(query));
      if (navigating) {
        if (query) {
          if (prefix) filtered = filtered.filter((entry) => entry.relPath.startsWith(prefix));
        } else if (prefix) {
          filtered = filtered.filter((entry) => entry.relPath.startsWith(prefix) && !entry.relPath.slice(prefix.length).includes('/'));
        } else {
          filtered = filtered.filter((entry) => !entry.relPath.includes('/'));
        }
      }
      const directories: FolderDirectory[] = [];
      if (!query) {
        const seen = new Map<string, number>();
        for (const entry of folder.entries) {
          if (!entry.relPath.startsWith(prefix)) continue;
          const rest = entry.relPath.slice(prefix.length);
          const slash = rest.indexOf('/');
          if (slash <= 0) continue;
          const name = rest.slice(0, slash);
          const relPath = `${prefix}${name}`;
          seen.set(relPath, (seen.get(relPath) ?? 0) + 1);
        }
        for (const [relPath, imageCount] of [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))) {
          directories.push({ relPath, name: relPath.split('/').pop() ?? relPath, imageCount });
        }
      }
      const pageSize = Math.max(1, Math.min(500, payload.pageSize ?? 120));
      const page = Math.max(1, payload.page ?? 1);
      const start = (page - 1) * pageSize;
      return {
        items: filtered.slice(start, start + pageSize).map((entry) => entryDto(folder, entry)),
        directories,
        dir: navigating ? dir : '',
        total: filtered.length,
        page,
        pageSize,
        folder: folderSource(folder)
      };
    },
    [CH.foldersEntry]: (payload: { folderId: string; relPath: string }) => {
      const folder = state.folders.find((item) => item.id === payload.folderId);
      if (!folder) return null;
      const entry = folder.entries.find((item) => item.relPath === payload.relPath);
      if (!entry) return null;
      return { ...entryDto(folder, entry), folderStatus: 'available' };
    },
    [CH.foldersCheckSelected]: (payload: { folderId: string; relPaths: string[] }) => {
      const folder = state.folders.find((item) => item.id === payload.folderId);
      if (!folder) return { folderStatus: 'unavailable', items: (payload.relPaths ?? []).map((relPath) => ({ relPath, status: 'missing', reason: '文件夹不可用' })) };
      return {
        folderStatus: 'available',
        items: (payload.relPaths ?? []).map((relPath) => {
          const entry = folder.entries.find((item) => item.relPath === relPath);
          return entry ? { relPath, status: 'ok', reason: null } : { relPath, status: 'missing', reason: '文件已被删除或移动' };
        })
      };
    },

    // prompts
    [CH.promptsList]: (): PromptLibrary => ({
      packs: [...builtinPacks, ...state.importedPacks],
      custom: state.customPrompts,
      favoriteKeys: state.favorites
    }),
    [CH.promptsCreate]: (payload: { title: string; text: string; category?: string; tags?: string[] }) => {
      const title = String(payload.title ?? '').trim();
      const text = String(payload.text ?? '').trim();
      if (!title) throw new ApiFailure('prompt_invalid', '请输入提示词标题');
      if (!text) throw new ApiFailure('prompt_invalid', '请输入提示词正文');
      const timestamp = now();
      const prompt: CustomPrompt = {
        id: `prm_mock_${nextId()}`,
        title,
        text,
        category: String(payload.category ?? '').trim(),
        tags: Array.isArray(payload.tags) ? payload.tags.map((tag) => String(tag).trim()).filter(Boolean) : [],
        favorite: false,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      state.customPrompts.unshift(prompt);
      persist();
      return prompt;
    },
    [CH.promptsUpdate]: (payload: { id: string; title: string; text: string; category?: string; tags?: string[] }) => {
      const prompt = state.customPrompts.find((item) => item.id === payload.id);
      if (!prompt) throw new ApiFailure('prompt_not_found', '提示词不存在');
      prompt.title = String(payload.title ?? '').trim();
      prompt.text = String(payload.text ?? '').trim();
      prompt.category = String(payload.category ?? '').trim();
      prompt.tags = Array.isArray(payload.tags) ? payload.tags.map((tag) => String(tag).trim()).filter(Boolean) : [];
      prompt.updatedAt = now();
      persist();
      return prompt;
    },
    [CH.promptsDelete]: (id: string) => {
      state.customPrompts = state.customPrompts.filter((item) => item.id !== id);
      state.favorites = state.favorites.filter((key) => key !== id);
      persist();
      return true;
    },
    [CH.promptsDeletePack]: (packId: string) => {
      if (builtinPacks.some((pack) => pack.id === packId)) throw new ApiFailure('prompt_pack_readonly', '内置提示词包只读，不能删除');
      state.importedPacks = state.importedPacks.filter((pack) => pack.id !== packId);
      persist();
      return true;
    },
    [CH.promptsToggleFavorite]: (key: string) => {
      if (!validFavoriteKey(key)) throw new ApiFailure('prompt_not_found', '提示词不存在');
      const exists = state.favorites.includes(key);
      state.favorites = exists ? state.favorites.filter((item) => item !== key) : [...state.favorites, key];
      const custom = state.customPrompts.find((item) => item.id === key);
      if (custom) custom.favorite = !exists;
      persist();
      return { favorite: !exists, favoriteKeys: [...state.favorites] };
    },
    [CH.promptsImportFile]: () => {
      const pack: PromptPack = {
        schemaVersion: 1,
        id: 'imported.mock-demo',
        name: '镜头与光线（示例导入包）',
        version: '1.0.0',
        license: '用户导入（演示数据）',
        author: '演示',
        prompts: [
          { id: 'anamorphic-closeup', title: '变形宽银幕特写', text: '变形宽银幕镜头特写，横向蓝色眩光，浅景深，夜晚城市灯光虚化', category: '电影感', tags: ['宽银幕', '夜景'] },
          { id: 'overhead-shadow', title: '顶光投影', text: '人物站在顶光下，地面投下几何感强烈的影子，极简构图，高对比', category: '人像', tags: ['顶光', '极简'] }
        ]
      };
      const replaced = state.importedPacks.some((item) => item.id === pack.id);
      state.importedPacks = [...state.importedPacks.filter((item) => item.id !== pack.id), pack];
      persist();
      return { packId: pack.id, packName: pack.name, count: pack.prompts.length, replaced };
    },
    [CH.promptsExportPack]: (payload: { packId?: string; promptIds?: string[]; destPath: string }) => {
      if (payload.packId) {
        const pack = [...builtinPacks, ...state.importedPacks].find((item) => item.id === payload.packId);
        if (!pack) throw new ApiFailure('prompt_pack_not_found', '提示词包不存在');
        return { path: payload.destPath, count: pack.prompts.length };
      }
      return { path: payload.destPath, count: payload.promptIds?.length ?? 0 };
    },

    // providers
    [CH.providersList]: (): ProviderRecord[] => state.providers.map((item) => ({ ...item.record })),
    [CH.providersSave]: (payload: { id?: string; name: string; baseUrl: string; apiKey?: string | null; models: string[]; capabilities: ProviderCapabilities }) => {
      const name = String(payload.name ?? '').trim();
      const baseUrl = String(payload.baseUrl ?? '').trim().replace(/\/+$/, '');
      if (!name) throw new ApiFailure('provider_invalid', '请填写渠道名称');
      if (!/^https?:\/\//i.test(baseUrl)) throw new ApiFailure('provider_invalid', 'Base URL 格式无效，例如 https://api.example.com/v1');
      const caps: ProviderCapabilities = {
        supportsEdit: payload.capabilities?.supportsEdit === true,
        maxReferenceImages: payload.capabilities?.supportsEdit ? Math.max(1, payload.capabilities?.maxReferenceImages ?? 1) : 0,
        sizes: payload.capabilities?.sizes?.length ? payload.capabilities.sizes : ['1024x1024'],
        qualities: payload.capabilities?.qualities ?? [],
        maxImagesPerRequest: Math.max(1, Math.min(8, payload.capabilities?.maxImagesPerRequest ?? 4))
      };
      const timestamp = now();
      const apiKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
      if (payload.id) {
        const existing = state.providers.find((item) => item.record.id === payload.id);
        if (!existing) throw new ApiFailure('provider_not_found', '模型渠道不存在');
        existing.record = {
          ...existing.record,
          name,
          baseUrl,
          models: payload.models ?? [],
          capabilities: caps,
          hasKey: apiKey ? true : existing.record.hasKey,
          keyHint: apiKey ? `••••${apiKey.slice(-4)}` : existing.record.keyHint,
          updatedAt: timestamp
        };
        if (apiKey) existing.apiKey = apiKey;
        persist();
        return { ...existing.record };
      }
      const id = `prov_mock_${nextId()}`;
      const provider: MockProvider = {
        record: {
          id,
          name,
          baseUrl,
          models: payload.models ?? [],
          capabilities: caps,
          hasKey: Boolean(apiKey),
          keyHint: apiKey ? `••••${apiKey.slice(-4)}` : null,
          createdAt: timestamp,
          updatedAt: timestamp
        },
        apiKey: apiKey || null
      };
      state.providers.push(provider);
      persist();
      return { ...provider.record };
    },
    [CH.providersDeleteKey]: (id: string) => {
      const provider = state.providers.find((item) => item.record.id === id);
      if (!provider) throw new ApiFailure('provider_not_found', '模型渠道不存在');
      provider.apiKey = null;
      provider.record = { ...provider.record, hasKey: false, keyHint: null, updatedAt: now() };
      persist();
      return { ...provider.record };
    },
    [CH.providersDelete]: (id: string) => {
      state.providers = state.providers.filter((item) => item.record.id !== id);
      persist();
      return true;
    },
    [CH.providersFetchModels]: () => fetchModels(),

    // generation
    [CH.generationStart]: (payload: { projectId: string; nodeId: string; providerId: string; model: string; prompt: string; params: { size?: string; n?: number; quality?: string }; references: GenerationJob['references'] }) => {
      const provider = state.providers.find((item) => item.record.id === payload.providerId);
      if (!provider) throw new ApiFailure('generation_no_provider', '请先选择模型渠道');
      if (!provider.apiKey) throw new ApiFailure('config_missing_key', '当前渠道还没有配置 API Key，请到「设置 → 模型渠道」填写');
      if (!payload.prompt?.trim()) throw new ApiFailure('generation_missing_prompt', '请先填写提示词，或连接一个提示词节点');
      if (!payload.model?.trim()) throw new ApiFailure('generation_no_model', '请选择或填写模型名称');
      const refs = payload.references ?? [];
      if (refs.length > 0 && !provider.record.capabilities.supportsEdit) {
        throw new ApiFailure('capability_unsupported', '当前渠道未开启「图生图 / 参考图编辑」，请到渠道设置中开启或断开参考图连接');
      }
      if (refs.length > provider.record.capabilities.maxReferenceImages) {
        throw new ApiFailure('references_too_many', `当前渠道最多支持 ${provider.record.capabilities.maxReferenceImages} 张参考图，当前选择了 ${refs.length} 张`);
      }
      for (const ref of refs) {
        if (ref.kind === 'asset' && !state.assets[ref.assetId]) {
          throw new ApiFailure('reference_invalid', '参考图素材不存在或已被清理');
        }
        if (ref.kind === 'folder' && !state.folders.some((folder) => folder.id === ref.folderId && folder.entries.some((entry) => entry.relPath === ref.relPath))) {
          throw new ApiFailure('folder_file_missing', `文件不存在或已被移动：${ref.relPath}`);
        }
      }
      const job: GenerationJob = {
        id: `gen_mock_${nextId()}`,
        projectId: payload.projectId,
        nodeId: payload.nodeId,
        providerId: payload.providerId,
        providerName: provider.record.name,
        model: payload.model,
        prompt: payload.prompt,
        params: { ...payload.params },
        references: refs,
        inputSnapshotAssetIds: [],
        outputAssetIds: [],
        status: 'queued',
        error: null,
        createdAt: now(),
        startedAt: null,
        finishedAt: null,
        outputs: []
      };
      state.jobs.unshift(job);
      persist();
      const clone = structuredClone(job);
      emit(EV.generationUpdate, clone);
      later(5, () => runMockJob(job.id));
      return { job: structuredClone(job) };
    },
    [CH.generationCancel]: (jobId: string) => {
      const job = state.jobs.find((item) => item.id === jobId);
      if (!job) throw new ApiFailure('job_not_found', '生成任务不存在');
      if (['succeeded', 'failed', 'canceled', 'interrupted'].includes(job.status)) {
        throw new ApiFailure('job_finished', '任务已经结束，无法取消');
      }
      job.status = 'canceled';
      job.error = { category: 'canceled', message: '已取消（已提交给上游的请求可能仍会计费）' };
      job.finishedAt = now();
      upsertJob(job);
      return structuredClone(job);
    },
    [CH.generationRetry]: (jobId: string) => {
      const source = state.jobs.find((item) => item.id === jobId);
      if (!source) throw new ApiFailure('job_not_found', '生成任务不存在');
      if (!['succeeded', 'failed', 'canceled', 'interrupted'].includes(source.status)) {
        throw new ApiFailure('job_active', '任务仍在进行中，不能重复提交');
      }
      const job: GenerationJob = {
        ...structuredClone(source),
        id: `gen_mock_${nextId()}`,
        status: 'queued',
        error: null,
        outputs: [],
        outputAssetIds: [],
        createdAt: now(),
        startedAt: null,
        finishedAt: null
      };
      state.jobs.unshift(job);
      persist();
      emit(EV.generationUpdate, structuredClone(job));
      later(5, () => runMockJob(job.id));
      return structuredClone(job);
    },
    [CH.generationList]: (payload?: { projectId?: string; limit?: number }) => {
      const list = payload?.projectId ? state.jobs.filter((job) => job.projectId === payload.projectId) : state.jobs;
      return structuredClone(list.slice(0, payload?.limit ?? 50));
    },

    // photocraft
    [CH.photocraftStatus]: () => mockPhotoCraftStatus(),
    [CH.photocraftSetPath]: (payload: { path: string | null }) => {
      const target = payload?.path ?? null;
      if (target !== null && !/photocraft.*\.exe$/i.test(target)) {
        throw new ApiFailure('photocraft_invalid_path', '无法使用该文件：文件名不是 PhotoCraft 可执行文件（PhotoCraft.exe）');
      }
      state.config.photoCraftPath = target;
      persist();
      return mockPhotoCraftStatus();
    },
    [CH.photocraftRedetect]: () => mockPhotoCraftStatus(),
    [CH.photocraftBeginEdit]: (payload: { projectId: string; sourceNodeId: string; source: { kind: 'asset'; assetId: string } | { kind: 'folder'; folderId: string; relPath: string }; sourceLabel?: string }) => {
      const sourceAsset = payload.source.kind === 'asset' ? state.assets[payload.source.assetId] : undefined;
      const session: PhotoCraftSession = {
        id: `eds_mock_${nextId()}`,
        projectId: payload.projectId,
        sourceNodeId: payload.sourceNodeId,
        resultNodeId: null,
        sourceAssetId: payload.source.kind === 'asset' ? payload.source.assetId : null,
        sourceLabel: payload.sourceLabel ?? (payload.source.kind === 'folder' ? payload.source.relPath : null),
        sourceFile: sourceAsset?.sourcePath ?? null,
        handoffRelDir: '',
        status: 'editing',
        mode: 'managed',
        managedDocPath: '',
        lastVersion: 0,
        versions: [],
        lastError: null,
        createdAt: now(),
        updatedAt: now()
      };
      session.handoffRelDir = `sessions/${session.id}`;
      session.managedDocPath = `sessions/${session.id}/source.png`;
      state.sessions.unshift(session);
      persist();
      later(MOCK_AUTO_VERSION_MS, () => {
        const current = state.sessions.find((item) => item.id === session.id);
        if (current && current.status !== 'closed') createVersion(current, 'sync');
      });
      return {
        session: structuredClone(session),
        message: '已在 PhotoCraft 打开（演示模式）。保存后会自动同步回画布；也可以随时点击「取回最新版本」。'
      };
    },
    [CH.photocraftPullLatest]: (payload: { sessionId: string }) => {
      const session = state.sessions.find((item) => item.id === payload.sessionId);
      if (!session) throw new ApiFailure('session_not_found', '编辑会话不存在');
      if (session.mode !== 'managed') {
        throw new ApiFailure('photocraft_degraded', '当前为直接打开模式，「取回最新版本」不可用。请在 PhotoCraft 中按 Ctrl+S 保存，或另存后拖回画布。');
      }
      later(MOCK_PULL_DELAY_MS, () => {
        const current = state.sessions.find((item) => item.id === payload.sessionId);
        if (current) createVersion(current, 'pull');
      });
      return { session: structuredClone(session), added: true };
    },
    [CH.photocraftListSessions]: (projectId?: string) =>
      structuredClone(projectId ? state.sessions.filter((session) => session.projectId === projectId) : state.sessions),
    [CH.photocraftBindResult]: (payload: { sessionId: string; resultNodeId: string }) => {
      const session = state.sessions.find((item) => item.id === payload.sessionId);
      if (!session) throw new ApiFailure('session_not_found', '编辑会话不存在');
      session.resultNodeId = payload.resultNodeId;
      session.updatedAt = now();
      persist();
      return structuredClone(session);
    },
    [CH.photocraftOpenDownloadPage]: () => true
  };

  // 让 TypeScript 确认 addImageVersion 在类型层面被使用（mock 中由前端 store 应用版本）
  void addImageVersion;
  void (null as unknown as ImageNode);

  singleton = {
    invoke(channel: string, payload?: unknown): Promise<unknown> {
      return new Promise((resolve) => {
        const handler = handlers[channel];
        if (!handler) {
          resolve({ ok: false, error: { code: 'ipc_blocked', message: `不允许的 IPC 通道：${channel}` } });
          return;
        }
        try {
          const data = handler(payload);
          resolve({ ok: true, data: data === undefined ? null : data });
        } catch (error) {
          if (error instanceof ApiFailure) resolve({ ok: false, error: error.shape });
          else if (error instanceof MockError) resolve({ ok: false, error: { code: error.code, message: error.message } });
          else resolve({ ok: false, error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) } });
        }
      });
    },
    on(event: string, listener: (payload: any) => void): () => void {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    }
  };

  // 清理：页面卸载时取消 mock 定时器（避免测试残留）
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    });
  }

  return singleton;
}

/** 仅供测试：清空现有 mock bridge 的演示状态（保留同一个 bridge 实例，避免 ipc.ts 缓存失效）。 */
export function resetMockBridgeForTests(): void {
  clearTimersRef?.();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  if (stateRef) {
    const fresh = freshState();
    for (const key of Object.keys(stateRef)) {
      delete (stateRef as unknown as Record<string, unknown>)[key];
    }
    Object.assign(stateRef, fresh);
    saveState(stateRef);
  }
  if (!singleton) {
    // 尚无实例时也清理存储即可
  }
}
