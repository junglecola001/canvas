import type { ImageVersion, PromptPack, ProjectDocument } from '@canvas/canvas-core';

/** IPC 通道名。渲染进程只能通过 preload 暴露的白名单通道调用主进程。 */
export const CH = {
  // app & config
  appInfo: 'app:info',
  appOpenPath: 'app:openPath',
  appChooseDirectory: 'app:chooseDirectory',
  appChooseImageFiles: 'app:chooseImageFiles',
  appChooseSavePath: 'app:chooseSavePath',
  appChoosePromptPackFile: 'app:choosePromptPackFile',
  appChoosePackageFile: 'app:choosePackageFile',
  appChooseExecutable: 'app:chooseExecutable',
  appFlushDone: 'app:flushDone',
  configGet: 'config:get',
  configUpdate: 'config:update',
  // projects
  projectsList: 'projects:list',
  projectsCreate: 'projects:create',
  projectsGet: 'projects:get',
  projectsSave: 'projects:save',
  projectsRename: 'projects:rename',
  projectsDelete: 'projects:delete',
  projectsBackups: 'projects:backups',
  projectsBackupNow: 'projects:backupNow',
  projectsRestoreBackup: 'projects:restoreBackup',
  projectsExportPackage: 'projects:exportPackage',
  projectsImportPackage: 'projects:importPackage',
  // assets
  assetsImportPaths: 'assets:importPaths',
  assetsImportBuffer: 'assets:importBuffer',
  assetsGet: 'assets:get',
  assetsExportSave: 'assets:exportSave',
  assetsGc: 'assets:gc',
  // folders
  foldersList: 'folders:list',
  foldersAdd: 'folders:add',
  foldersRemove: 'folders:remove',
  foldersUpdate: 'folders:update',
  foldersRescan: 'folders:rescan',
  foldersEntries: 'folders:entries',
  foldersEntry: 'folders:entry',
  foldersCheckSelected: 'folders:checkSelected',
  // prompts
  promptsList: 'prompts:list',
  promptsCreate: 'prompts:create',
  promptsUpdate: 'prompts:update',
  promptsDelete: 'prompts:delete',
  promptsDeletePack: 'prompts:deletePack',
  promptsToggleFavorite: 'prompts:toggleFavorite',
  promptsImportFile: 'prompts:importFile',
  promptsExportPack: 'prompts:exportPack',
  // providers
  providersList: 'providers:list',
  providersSave: 'providers:save',
  providersDeleteKey: 'providers:deleteKey',
  providersDelete: 'providers:delete',
  providersFetchModels: 'providers:fetchModels',
  // generation
  generationStart: 'generation:start',
  generationCancel: 'generation:cancel',
  generationRetry: 'generation:retry',
  generationList: 'generation:list',
  // photocraft
  photocraftStatus: 'photocraft:status',
  photocraftSetPath: 'photocraft:setPath',
  photocraftRedetect: 'photocraft:redetect',
  photocraftBeginEdit: 'photocraft:beginEdit',
  photocraftPullLatest: 'photocraft:pullLatest',
  photocraftListSessions: 'photocraft:listSessions',
  photocraftBindResult: 'photocraft:bindResult',
  photocraftOpenDownloadPage: 'photocraft:openDownloadPage'
} as const;

export const EV = {
  generationUpdate: 'event:generation:update',
  foldersChanged: 'event:folders:changed',
  foldersScan: 'event:folders:scan',
  photocraftVersion: 'event:photocraft:version',
  photocraftStatus: 'event:photocraft:status',
  requestFlush: 'event:app:request-flush'
} as const;

export interface AppErrorShape {
  code: string;
  message: string;
  detail?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  isElectron: boolean;
  dataDir: string;
  configDir: string;
  logsDir: string;
  handoffDir: string;
  dbPath: string;
  configPath: string;
  versions: { electron: string | null; chrome: string | null; node: string };
}

export type ThemeMode = 'light' | 'dark' | 'system';

export const PANEL_WIDTH_LIMITS = {
  left: { min: 240, max: 640, default: 336 },
  inspector: { min: 260, max: 640, default: 312 }
} as const;

export interface Config {
  theme: ThemeMode;
  language: 'zh-CN';
  photoCraftPath: string | null;
  /** 生成图片的输出文件夹；选择后生成结果会另存到该目录，PhotoCraft 修改也会写回源文件。 */
  outputDir: string | null;
  retentionDays: number;
  concurrency: number;
  /** 左侧栏宽度（px）。 */
  leftPanelWidth: number;
  /** 右侧检查器宽度（px）。 */
  inspectorWidth: number;
  lastProjectId: string | null;
  lastGeneration: { providerId: string | null; model: string; size: string; n: number };
  window: { width: number; height: number };
}

export interface ProjectSummary {
  id: string;
  name: string;
  nodeCount: number;
  assetCount: number;
  createdAt: string;
  updatedAt: string;
  thumbnailAssetId: string | null;
  thumbnailUrl: string | null;
}

export interface ProjectRecord {
  id: string;
  name: string;
  document: ProjectDocument;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSaveInput {
  id: string;
  document: ProjectDocument;
  baseRevision: number;
  reason?: 'autosave' | 'manual' | 'flush' | 'generation' | 'photocraft' | 'system';
}

export interface SaveResult {
  id: string;
  revision: number;
  updatedAt: string;
  backupCreated: boolean;
}

export interface ProjectBackup {
  id: number;
  projectId: string;
  createdAt: string;
  reason: string;
  name: string;
  nodeCount: number;
  sizeBytes: number;
}

export interface ExportPackageInput {
  projectId: string;
  destPath: string;
}

export interface ExportPackageResult {
  path: string;
  assetCount: number;
  bytes: number;
}

export interface ImportPackageInput {
  path: string;
}

export interface ImportPackageResult {
  project: ProjectRecord;
  importedAssets: number;
  missingAssets: number;
}

export interface ProjectDeleteInput {
  id: string;
  deleteExclusiveAssets?: boolean;
}

// ---------- assets ----------
export type AssetSourceKind =
  | 'upload'
  | 'paste'
  | 'generated'
  | 'photocraft-edit'
  | 'generation-input'
  | 'folder-import'
  | 'project-import';

export interface AssetRecord {
  id: string;
  sha256: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  originalName: string | null;
  sourceKind: AssetSourceKind;
  /** 用户输出文件夹中的源文件路径（生成结果保存后记录，PhotoCraft 修改会写回该文件）。 */
  sourcePath: string | null;
  createdAt: string;
  url: string;
  thumbUrl: string;
}

export interface ImportPathsInput {
  paths: string[];
  sourceKind?: AssetSourceKind;
}

export interface ImportBufferInput {
  bytes: Uint8Array | ArrayBuffer;
  originalName?: string | null;
  sourceKind?: AssetSourceKind;
}

export interface ExportAssetInput {
  assetId: string;
  destPath: string;
}

export interface ExportAssetResult {
  path: string;
  bytes: number;
}

export interface GcResult {
  scanned: number;
  deletedAssets: number;
  freedBytes: number;
  keptReferenced: number;
  keptRecent: number;
  /** 以下为存储清理附带释放的空间与数量（向后兼容，可选）。 */
  deletedBackups?: number;
  deletedThumbs?: number;
  deletedTempFiles?: number;
  deletedHandoffDirs?: number;
  deletedLogs?: number;
  cleanupFreedBytes?: number;
}

// ---------- folders ----------
export type FolderStatus = 'available' | 'unavailable' | 'scanning';
export type FolderEntryStatus = 'ok' | 'missing' | 'unsupported' | 'too_large' | 'decode_failed';

export interface FolderSource {
  id: string;
  name: string;
  path: string;
  pathCanonical: string;
  recursive: boolean;
  createdAt: string;
  lastScanAt: string | null;
  status: FolderStatus;
  entryCount: number;
  okCount: number;
  missingCount: number;
}

export interface FolderEntry {
  folderId: string;
  relPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  width: number | null;
  height: number | null;
  format: string | null;
  status: FolderEntryStatus;
  reason: string | null;
  thumbUrl: string | null;
  fileUrl: string;
}

export interface FolderDirectory {
  /** 相对根目录的子文件夹路径（正斜杠）。 */
  relPath: string;
  name: string;
  /** 该子文件夹（含更深层）下的图片数量。 */
  imageCount: number;
}

export interface FolderPage {
  items: FolderEntry[];
  /** 当前作用域下的直接子文件夹。 */
  directories: FolderDirectory[];
  /** 当前浏览的相对目录（默认根目录 ''）。 */
  dir: string;
  total: number;
  page: number;
  pageSize: number;
  folder: FolderSource;
}

export interface FolderEntriesInput {
  folderId: string;
  page?: number;
  pageSize?: number;
  query?: string;
  /** 目录导航：'' 表示根目录只返回直接文件；省略时保持旧的扁平返回全部条目。 */
  dir?: string;
}

export interface FolderAddInput {
  path: string;
  recursive?: boolean;
}

export interface FolderUpdateInput {
  folderId: string;
  recursive?: boolean;
}

export interface FolderEntryInput {
  folderId: string;
  relPath: string;
}

export interface FolderCheckSelectedInput {
  folderId: string;
  relPaths: string[];
}

export interface FolderChangeEvent {
  folderId: string;
  added: number;
  updated: number;
  removed: number;
  reason: 'watch' | 'manual' | 'scan';
}

export interface FolderScanEvent {
  folderId: string;
  scanned: number;
  done: boolean;
}

// ---------- prompts ----------
export interface CustomPrompt {
  id: string;
  title: string;
  text: string;
  category: string;
  tags: string[];
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromptLibrary {
  packs: PromptPack[];
  custom: CustomPrompt[];
  favoriteKeys: string[];
}

export interface PromptInput {
  title: string;
  text: string;
  category?: string;
  tags?: string[];
}

export interface PromptUpdateInput extends PromptInput {
  id: string;
}

export interface PromptImportResult {
  packId: string;
  packName: string;
  count: number;
  replaced: boolean;
}

export interface PromptExportInput {
  /** 内置包 id，或自定义提示词 id 列表（二选一）。 */
  packId?: string;
  promptIds?: string[];
  destPath: string;
}

export interface PromptExportResult {
  path: string;
  count: number;
}

// ---------- providers ----------
export interface ProviderCapabilities {
  supportsEdit: boolean;
  maxReferenceImages: number;
  sizes: string[];
  qualities: string[];
  maxImagesPerRequest: number;
}

export interface ProviderRecord {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  capabilities: ProviderCapabilities;
  hasKey: boolean;
  keyHint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderInput {
  id?: string;
  name: string;
  baseUrl: string;
  /** 仅传入新密钥时更新；省略或 null 表示保持原密钥。 */
  apiKey?: string | null;
  models: string[];
  capabilities: ProviderCapabilities;
}

export interface FetchModelsInput {
  providerId?: string;
  baseUrl?: string;
  apiKey?: string;
}

// ---------- generation ----------
export type GenerationStatus =
  | 'queued'
  | 'preparing'
  | 'submitting'
  | 'running'
  | 'downloading'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'interrupted';

export type GenerationErrorCategory =
  | 'config'
  | 'auth'
  | 'rate_limit'
  | 'upstream'
  | 'network'
  | 'timeout'
  | 'result_parse'
  | 'storage'
  | 'canceled'
  | 'interrupted'
  | 'unknown';

export interface GenerationError {
  category: GenerationErrorCategory;
  message: string;
  status?: number | null;
  detail?: string | null;
}

export type GenerationReference = { kind: 'asset'; assetId: string } | { kind: 'folder'; folderId: string; relPath: string };

export interface GenerationParams {
  size?: string;
  n?: number;
  quality?: string;
}

export interface GenerationStartInput {
  projectId: string;
  nodeId: string;
  providerId: string;
  model: string;
  prompt: string;
  params: GenerationParams;
  references: GenerationReference[];
}

export interface GenerationOutput {
  assetId: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  url: string;
  thumbUrl: string;
  /** 如果已在设置中选择输出文件夹，则为写入该文件夹后的文件路径。 */
  savedPath?: string | null;
}

export interface GenerationJob {
  id: string;
  projectId: string;
  nodeId: string;
  providerId: string;
  providerName: string;
  model: string;
  prompt: string;
  params: GenerationParams;
  references: GenerationReference[];
  inputSnapshotAssetIds: string[];
  outputAssetIds: string[];
  status: GenerationStatus;
  error: GenerationError | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  outputs: GenerationOutput[];
}

export interface GenerationStartResult {
  job: GenerationJob;
}

// ---------- photocraft ----------
export type PhotoCraftStatusKind = 'not_installed' | 'invalid' | 'ready' | 'incompatible';

export type PhotoCraftSessionStatus = 'editing' | 'degraded' | 'closed' | 'error';

export interface PhotoCraftStatus {
  status: PhotoCraftStatusKind;
  path: string | null;
  version: string | null;
  source: 'config' | 'registry' | 'common' | 'manual' | null;
  message: string;
  controlNote: string;
}

export interface PhotoCraftSession {
  id: string;
  projectId: string;
  sourceNodeId: string;
  resultNodeId: string | null;
  sourceAssetId: string | null;
  sourceLabel: string | null;
  /** 需要写回的用户源文件路径（生成结果保存在输出文件夹时）。 */
  sourceFile: string | null;
  handoffRelDir: string;
  status: PhotoCraftSessionStatus;
  mode: 'managed' | 'degraded';
  managedDocPath: string | null;
  lastVersion: number;
  versions: ImageVersion[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SourceRef = { kind: 'asset'; assetId: string } | { kind: 'folder'; folderId: string; relPath: string };

export interface PhotoCraftBeginInput {
  projectId: string;
  sourceNodeId: string;
  source: SourceRef;
  sourceLabel?: string;
}

export interface PhotoCraftBeginResult {
  session: PhotoCraftSession;
  message: string;
}

export interface PhotoCraftPullInput {
  sessionId: string;
}

export interface PhotoCraftBindInput {
  sessionId: string;
  resultNodeId: string;
}

export interface PhotoCraftVersionEvent {
  session: PhotoCraftSession;
  version: ImageVersion;
  via: 'sync' | 'pull';
  width: number | null;
  height: number | null;
  url: string;
  thumbUrl: string;
}

// ---------- misc dialog inputs ----------
export interface ChooseDirectoryInput {
  title?: string;
}

export interface ChooseSavePathInput {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface UpdateConfigInput {
  patch: Partial<Config>;
}

export interface AppInfoInput {
  none?: never;
}

/** preload 暴露给渲染进程的桥接口。 */
export interface CanvasBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(event: string, listener: (payload: any) => void): () => void;
}

export const ALLOWED_CHANNELS: string[] = [...Object.values(CH), EV.requestFlush];
export const ALLOWED_EVENTS: string[] = [
  EV.generationUpdate,
  EV.foldersChanged,
  EV.foldersScan,
  EV.photocraftVersion,
  EV.photocraftStatus,
  EV.requestFlush
];
