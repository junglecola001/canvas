import {
  CH,
  type AppInfo,
  type AssetRecord,
  type CanvasBridge,
  type Config,
  type CustomPrompt,
  type ExportAssetInput,
  type ExportAssetResult,
  type ExportPackageInput,
  type ExportPackageResult,
  type FetchModelsInput,
  type FolderAddInput,
  type FolderCheckSelectedInput,
  type FolderEntriesInput,
  type FolderEntry,
  type FolderEntryInput,
  type FolderPage,
  type FolderSource,
  type FolderUpdateInput,
  type GcResult,
  type GenerationJob,
  type GenerationStartInput,
  type GenerationStartResult,
  type ImportBufferInput,
  type ImportPackageInput,
  type ImportPackageResult,
  type ImportPathsInput,
  type PhotoCraftBeginInput,
  type PhotoCraftBeginResult,
  type PhotoCraftBindInput,
  type PhotoCraftPullInput,
  type PhotoCraftSession,
  type PhotoCraftStatus,
  type ProjectBackup,
  type ProjectDeleteInput,
  type ProjectRecord,
  type ProjectSaveInput,
  type ProjectSummary,
  type PromptExportInput,
  type PromptExportResult,
  type PromptImportResult,
  type PromptInput,
  type PromptLibrary,
  type PromptUpdateInput,
  type ProviderInput,
  type ProviderRecord,
  type SaveResult,
  type UpdateConfigInput
} from '../../../shared/api';
import type { AppErrorShape } from '../../../shared/api';

export class ApiError extends Error {
  readonly code: string;
  readonly detail?: string;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.detail = detail;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

type Envelope<T> = { ok: true; data: T } | { ok: false; error: AppErrorShape };

let bridgePromise: Promise<CanvasBridge> | null = null;

/** 取得桥：Electron 里是 preload 暴露的 window.canvasBridge；浏览器里退回 Mock Bridge。 */
export function getBridge(): Promise<CanvasBridge> {
  if (bridgePromise) return bridgePromise;
  bridgePromise = (async () => {
    if (typeof window !== 'undefined' && window.canvasBridge) return window.canvasBridge;
    const { createMockBridge } = await import('./mockBridge');
    return createMockBridge();
  })();
  return bridgePromise;
}

export function isMockEnvironment(): boolean {
  return typeof window !== 'undefined' && !window.canvasBridge;
}

/** 统一调用入口：所有 IPC 结果都是 { ok, data | error } 信封，在这里拆封并抛出 ApiError。 */
export async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const bridge = await getBridge();
  let response: unknown;
  try {
    response = await bridge.invoke(channel, payload);
  } catch (error) {
    throw new ApiError('ipc_failed', error instanceof Error ? error.message : 'IPC 调用失败');
  }
  if (!response || typeof response !== 'object') {
    throw new ApiError('ipc_invalid_response', '主进程返回了无法识别的响应');
  }
  const envelope = response as Envelope<T>;
  if (envelope.ok) return envelope.data;
  throw new ApiError(envelope.error?.code ?? 'internal_error', envelope.error?.message ?? '内部错误', envelope.error?.detail);
}

/** 订阅主进程事件；返回同步的取消函数。 */
export function onEvent<T = any>(event: string, listener: (payload: T) => void): () => void {
  let off: (() => void) | null = null;
  let disposed = false;
  void getBridge().then((bridge) => {
    if (disposed) return;
    off = bridge.on(event, listener);
  });
  return () => {
    disposed = true;
    if (off) off();
  };
}

/** 类型化 IPC 封装：渲染层唯一与主进程通信的地方。 */
export const api = {
  // app & config
  appInfo: () => call<AppInfo>(CH.appInfo),
  appOpenPath: (targetPath: string) => call<boolean>(CH.appOpenPath, targetPath),
  chooseDirectory: (title?: string) => call<string | null>(CH.appChooseDirectory, { title }),
  chooseImageFiles: () => call<string[]>(CH.appChooseImageFiles),
  chooseSavePath: (input: { title?: string; defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }) =>
    call<string | null>(CH.appChooseSavePath, input),
  choosePromptPackFile: () => call<string | null>(CH.appChoosePromptPackFile),
  choosePackageFile: () => call<string | null>(CH.appChoosePackageFile),
  chooseExecutable: () => call<string | null>(CH.appChooseExecutable),
  flushDone: () => call<boolean>(CH.appFlushDone),
  configGet: () => call<Config>(CH.configGet),
  configUpdate: (patch: UpdateConfigInput['patch']) => call<Config>(CH.configUpdate, { patch }),

  // projects
  projectsList: () => call<ProjectSummary[]>(CH.projectsList),
  projectsCreate: (name?: string) => call<ProjectRecord>(CH.projectsCreate, name),
  projectsGet: (id: string) => call<ProjectRecord>(CH.projectsGet, id),
  projectsSave: (input: ProjectSaveInput) => call<SaveResult>(CH.projectsSave, input),
  projectsRename: (id: string, name: string) => call<ProjectRecord>(CH.projectsRename, { id, name }),
  projectsDelete: (input: ProjectDeleteInput) => call<boolean>(CH.projectsDelete, input),
  projectsBackups: (projectId: string) => call<ProjectBackup[]>(CH.projectsBackups, projectId),
  projectsBackupNow: (projectId: string) => call<ProjectBackup[]>(CH.projectsBackupNow, projectId),
  projectsRestoreBackup: (backupId: number) => call<ProjectRecord>(CH.projectsRestoreBackup, backupId),
  projectsExportPackage: (input: ExportPackageInput) => call<ExportPackageResult>(CH.projectsExportPackage, input),
  projectsImportPackage: (input: ImportPackageInput) => call<ImportPackageResult>(CH.projectsImportPackage, input),

  // assets
  assetsImportPaths: (input: ImportPathsInput) => call<AssetRecord[]>(CH.assetsImportPaths, input),
  assetsImportBuffer: (input: ImportBufferInput) => call<AssetRecord>(CH.assetsImportBuffer, input),
  assetsGet: (assetId: string) => call<AssetRecord>(CH.assetsGet, assetId),
  assetsExportSave: (input: ExportAssetInput) => call<ExportAssetResult>(CH.assetsExportSave, input),
  assetsGc: () => call<GcResult>(CH.assetsGc),

  // folders
  foldersList: () => call<FolderSource[]>(CH.foldersList),
  foldersAdd: (input: FolderAddInput) => call<FolderSource>(CH.foldersAdd, input),
  foldersRemove: (folderId: string) => call<boolean>(CH.foldersRemove, folderId),
  foldersUpdate: (input: FolderUpdateInput) => call<FolderSource>(CH.foldersUpdate, input),
  foldersRescan: (folderId: string) => call<FolderSource>(CH.foldersRescan, folderId),
  foldersEntries: (input: FolderEntriesInput) => call<FolderPage>(CH.foldersEntries, input),
  foldersEntry: (input: FolderEntryInput) => call<(FolderEntry & { folderStatus: string }) | null>(CH.foldersEntry, input),
  foldersCheckSelected: (input: FolderCheckSelectedInput) =>
    call<{ folderStatus: string; items: Array<{ relPath: string; status: string; reason: string | null }> }>(CH.foldersCheckSelected, input),

  // prompts
  promptsList: () => call<PromptLibrary>(CH.promptsList),
  promptsCreate: (input: PromptInput) => call<CustomPrompt>(CH.promptsCreate, input),
  promptsUpdate: (input: PromptUpdateInput) => call<CustomPrompt>(CH.promptsUpdate, input),
  promptsDelete: (id: string) => call<boolean>(CH.promptsDelete, id),
  promptsDeletePack: (packId: string) => call<boolean>(CH.promptsDeletePack, packId),
  promptsToggleFavorite: (key: string) => call<{ favorite: boolean; favoriteKeys: string[] }>(CH.promptsToggleFavorite, key),
  promptsImportFile: (filePath: string) => call<PromptImportResult>(CH.promptsImportFile, filePath),
  promptsExportPack: (input: PromptExportInput) => call<PromptExportResult>(CH.promptsExportPack, input),

  // providers
  providersList: () => call<ProviderRecord[]>(CH.providersList),
  providersSave: (input: ProviderInput) => call<ProviderRecord>(CH.providersSave, input),
  providersDeleteKey: (id: string) => call<ProviderRecord>(CH.providersDeleteKey, id),
  providersDelete: (id: string) => call<boolean>(CH.providersDelete, id),
  providersFetchModels: (input: FetchModelsInput) => call<string[]>(CH.providersFetchModels, input),

  // generation
  generationStart: (input: GenerationStartInput) => call<GenerationStartResult>(CH.generationStart, input),
  generationCancel: (jobId: string) => call<GenerationJob>(CH.generationCancel, jobId),
  generationRetry: (jobId: string) => call<GenerationJob>(CH.generationRetry, jobId),
  generationList: (input?: { projectId?: string; limit?: number }) => call<GenerationJob[]>(CH.generationList, input ?? {}),

  // photocraft
  photocraftStatus: (force = false) => call<PhotoCraftStatus>(CH.photocraftStatus, force),
  photocraftSetPath: (path: string | null) => call<PhotoCraftStatus>(CH.photocraftSetPath, { path }),
  photocraftRedetect: () => call<PhotoCraftStatus>(CH.photocraftRedetect),
  photocraftBeginEdit: (input: PhotoCraftBeginInput) => call<PhotoCraftBeginResult>(CH.photocraftBeginEdit, input),
  photocraftPullLatest: (input: PhotoCraftPullInput) => call<{ session: PhotoCraftSession; added: boolean }>(CH.photocraftPullLatest, input),
  photocraftListSessions: (projectId?: string) => call<PhotoCraftSession[]>(CH.photocraftListSessions, projectId),
  photocraftBindResult: (input: PhotoCraftBindInput) => call<PhotoCraftSession>(CH.photocraftBindResult, input),
  photocraftOpenDownloadPage: () => call<boolean>(CH.photocraftOpenDownloadPage)
};
