import { dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import {
  CH,
  type AppInfo,
  type ChooseDirectoryInput,
  type ChooseSavePathInput,
  type ExportAssetInput,
  type ExportPackageInput,
  type FetchModelsInput,
  type FolderAddInput,
  type FolderEntriesInput,
  type FolderUpdateInput,
  type ImportBufferInput,
  type ImportPackageInput,
  type ImportPathsInput,
  type PhotoCraftBeginInput,
  type PhotoCraftBindInput,
  type PhotoCraftPullInput,
  type PromptExportInput,
  type PromptInput,
  type PromptUpdateInput,
  type ProjectDeleteInput,
  type ProjectSaveInput,
  type ProviderInput,
  type UpdateConfigInput
} from '../../shared/api';
import type { AppContext } from '../appContext';
import { AppError, toAppErrorShape } from '../errors';
import { folderFileUrl, folderThumbUrl } from '../assets/urls';

export interface IpcHooks {
  getWindow: () => BrowserWindow | null;
  getAppInfo: () => Pick<AppInfo, 'name' | 'version' | 'isElectron' | 'versions'>;
  onFlushDone: () => void;
  openExternal: (url: string) => Promise<void>;
}

type Envelope = { ok: true; data: unknown } | { ok: false; error: ReturnType<typeof toAppErrorShape> };

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new AppError('validation_error', `缺少参数：${field}`);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function registerIpc(ctx: AppContext, hooks: IpcHooks): void {
  const handle = <TArg, TResult>(channel: string, fn: (arg: TArg) => TResult | Promise<TResult>): void => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, arg: TArg): Promise<Envelope> => {
      try {
        const data = await fn(arg);
        return { ok: true, data };
      } catch (error) {
        const shape = toAppErrorShape(error);
        if (shape.code === 'internal_error') {
          ctx.logger.error('ipc.unhandled_error', { channel, code: shape.code });
        }
        return { ok: false, error: shape };
      }
    });
  };

  // ---------- app & config ----------
  handle(CH.appInfo, (): AppInfo => {
    const extra = hooks.getAppInfo();
    return {
      ...extra,
      platform: process.platform,
      arch: process.arch,
      dataDir: ctx.paths.dataDir,
      configDir: ctx.paths.configDir,
      logsDir: ctx.paths.logsDir,
      handoffDir: ctx.paths.handoffDir,
      dbPath: ctx.paths.dbPath,
      configPath: ctx.paths.configPath
    };
  });
  handle(CH.appOpenPath, async (targetPath: string) => {
    requireString(targetPath, 'path');
    const error = await shell.openPath(targetPath);
    if (error) throw new AppError('open_failed', `无法打开：${error}`);
    return true;
  });
  handle(CH.appChooseDirectory, async (input?: ChooseDirectoryInput) => {
    const win = hooks.getWindow();
    const result = win
      ? await dialog.showOpenDialog(win, { title: input?.title ?? '选择文件夹', properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ title: input?.title ?? '选择文件夹', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle(CH.appChooseImageFiles, async () => {
    const win = hooks.getWindow();
    const options: Electron.OpenDialogOptions = {
      title: '选择图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff'] }]
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  });
  handle(CH.appChooseSavePath, async (input?: ChooseSavePathInput) => {
    const win = hooks.getWindow();
    const options: Electron.SaveDialogOptions = {
      title: input?.title ?? '保存到',
      defaultPath: input?.defaultPath,
      filters: input?.filters
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  });
  handle(CH.appChoosePromptPackFile, async () => {
    const win = hooks.getWindow();
    const options: Electron.OpenDialogOptions = {
      title: '导入提示词包',
      properties: ['openFile'],
      filters: [{ name: '提示词包 JSON', extensions: ['json'] }]
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle(CH.appChoosePackageFile, async () => {
    const win = hooks.getWindow();
    const options: Electron.OpenDialogOptions = {
      title: '导入项目包',
      properties: ['openFile'],
      filters: [{ name: 'Canvas 项目包', extensions: ['zip'] }]
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle(CH.appChooseExecutable, async () => {
    const win = hooks.getWindow();
    const options: Electron.OpenDialogOptions = {
      title: '选择 PhotoCraft 可执行文件',
      properties: ['openFile'],
      filters: [{ name: 'PhotoCraft', extensions: ['exe'] }]
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle(CH.appFlushDone, () => {
    hooks.onFlushDone();
    return true;
  });
  handle(CH.configGet, () => ctx.config.get());
  handle(CH.configUpdate, (input: UpdateConfigInput) => {
    const updated = ctx.config.update(input?.patch ?? {});
    ctx.generation.notifyConfigChanged();
    return updated;
  });

  // ---------- projects ----------
  handle(CH.projectsList, () => ctx.projects.list());
  handle(CH.projectsCreate, (name?: string) => ctx.projects.create(typeof name === 'string' ? name : undefined));
  handle(CH.projectsGet, (id: string) => ctx.projects.get(requireString(id, 'id')));
  handle(CH.projectsSave, (input: ProjectSaveInput) => ctx.projects.save(input));
  handle(CH.projectsRename, (input: { id: string; name: string }) => ctx.projects.rename(requireString(input?.id, 'id'), requireString(input?.name, 'name')));
  handle(CH.projectsDelete, (input: ProjectDeleteInput) => ctx.projects.delete(input));
  handle(CH.projectsBackups, (projectId: string) => ctx.projects.backups(requireString(projectId, 'projectId')));
  handle(CH.projectsBackupNow, (projectId: string) => ctx.projects.backupNow(requireString(projectId, 'projectId')));
  handle(CH.projectsRestoreBackup, (backupId: number) => {
    if (typeof backupId !== 'number' || !Number.isFinite(backupId)) throw new AppError('validation_error', '缺少参数：backupId');
    return ctx.projects.restoreBackup(backupId);
  });
  handle(CH.projectsExportPackage, (input: ExportPackageInput) => ctx.projects.exportPackage(input));
  handle(CH.projectsImportPackage, (input: ImportPackageInput) => ctx.projects.importPackage(input));

  // ---------- assets ----------
  handle(CH.assetsImportPaths, async (input: ImportPathsInput) => {
    const paths = Array.isArray(input?.paths) ? input.paths.filter((item): item is string => typeof item === 'string') : [];
    if (paths.length === 0) throw new AppError('import_invalid', '没有选择图片');
    if (paths.length > 100) throw new AppError('import_invalid', '一次最多导入 100 张图片');
    const results = [];
    for (const filePath of paths) {
      results.push(await ctx.assets.importFile(filePath, input.sourceKind ?? 'upload'));
    }
    return results;
  });
  handle(CH.assetsImportBuffer, async (input: ImportBufferInput) => {
    if (!input || !(input.bytes instanceof Uint8Array || input.bytes instanceof ArrayBuffer)) {
      throw new AppError('import_invalid', '图片数据无效');
    }
    const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
    if (bytes.byteLength === 0) throw new AppError('import_invalid', '图片数据为空');
    if (bytes.byteLength > 64 * 1024 * 1024) throw new AppError('asset_too_large', '图片超过 64 MiB 上限');
    return ctx.assets.ingestBytes(bytes, { sourceKind: input.sourceKind ?? 'paste', originalName: input.originalName ?? null });
  });
  handle(CH.assetsGet, (id: string) => {
    const record = ctx.assets.get(requireString(id, 'assetId'));
    if (!record) throw new AppError('asset_missing', '素材不存在');
    return record;
  });
  handle(CH.assetsExportSave, (input: ExportAssetInput) => {
    return ctx.assets.exportSave(requireString(input?.assetId, 'assetId'), requireString(input?.destPath, 'destPath'));
  });
  handle(CH.assetsGc, () => ctx.gc());

  // ---------- folders ----------
  handle(CH.foldersList, () => ctx.folders.listFolders());
  handle(CH.foldersAdd, (input: FolderAddInput) => ctx.folders.add(input));
  handle(CH.foldersRemove, (folderId: string) => {
    ctx.folders.remove(requireString(folderId, 'folderId'));
    return true;
  });
  handle(CH.foldersUpdate, (input: FolderUpdateInput) => ctx.folders.update(input));
  handle(CH.foldersRescan, async (folderId: string) => {
    const id = requireString(folderId, 'folderId');
    await ctx.folders.rescan(id);
    return ctx.folders.getFolder(id);
  });
  handle(CH.foldersEntries, (input: FolderEntriesInput) => ctx.folders.entries(input));
  handle(CH.foldersEntry, (input: { folderId: string; relPath: string }) => {
    const folderId = requireString(input?.folderId, 'folderId');
    const relPath = requireString(input?.relPath, 'relPath');
    try {
      const row = ctx.folders.getEntryRow(folderId, relPath);
      if (!row) return null;
      const folder = ctx.folders.getFolder(folderId);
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
        status: row.status,
        reason: row.reason,
        thumbUrl: ok ? folderThumbUrl(folderId, row.rel_path, row.mtime_ms) : null,
        fileUrl: ok ? folderFileUrl(folderId, row.rel_path, row.mtime_ms) : '',
        folderStatus: folder.status
      };
    } catch {
      return null;
    }
  });
  handle(CH.foldersCheckSelected, (input: { folderId: string; relPaths: string[] }) => {
    const folderId = requireString(input?.folderId, 'folderId');
    const relPaths = Array.isArray(input?.relPaths) ? input.relPaths.filter((item): item is string => typeof item === 'string').slice(0, 5000) : [];
    const folder = ctx.folders.getFolder(folderId);
    const result: Array<{ relPath: string; status: string; reason: string | null }> = [];
    for (const relPath of relPaths) {
      const row = ctx.folders.getEntryRow(folderId, relPath);
      if (!row) result.push({ relPath, status: 'missing', reason: '文件已被删除或移动' });
      else result.push({ relPath, status: row.status, reason: row.reason });
    }
    return { folderStatus: folder.status, items: result };
  });

  // ---------- prompts ----------
  handle(CH.promptsList, () => ctx.prompts.list());
  handle(CH.promptsCreate, (input: PromptInput) => ctx.prompts.create(input));
  handle(CH.promptsUpdate, (input: PromptUpdateInput) => ctx.prompts.update(input));
  handle(CH.promptsDelete, (id: string) => {
    ctx.prompts.delete(requireString(id, 'id'));
    return true;
  });
  handle(CH.promptsDeletePack, (packId: string) => {
    ctx.prompts.deletePack(requireString(packId, 'packId'));
    return true;
  });
  handle(CH.promptsToggleFavorite, (key: string) => ctx.prompts.toggleFavorite(requireString(key, 'key')));
  handle(CH.promptsImportFile, (filePath: string) => ctx.prompts.importFromFile(requireString(filePath, 'path')));
  handle(CH.promptsExportPack, (input: PromptExportInput) => ctx.prompts.exportPack(input));

  // ---------- providers ----------
  handle(CH.providersList, () => ctx.providers.list());
  handle(CH.providersSave, (input: ProviderInput) => ctx.providers.save(input));
  handle(CH.providersDeleteKey, (id: string) => ctx.providers.deleteKey(requireString(id, 'id')));
  handle(CH.providersDelete, (id: string) => {
    ctx.providers.delete(requireString(id, 'id'));
    return true;
  });
  handle(CH.providersFetchModels, (input: FetchModelsInput) => ctx.providers.fetchModels(input ?? {}));

  // ---------- generation ----------
  handle(CH.generationStart, (input: import('../../shared/api').GenerationStartInput) => ctx.generation.start(input));
  handle(CH.generationCancel, (jobId: string) => ctx.generation.cancel(requireString(jobId, 'jobId')));
  handle(CH.generationRetry, (jobId: string) => ctx.generation.retry(requireString(jobId, 'jobId')));
  handle(CH.generationList, (input?: { projectId?: string; limit?: number } | string) => {
    if (typeof input === 'string') return ctx.generation.list(input);
    return ctx.generation.list(optionalString(input?.projectId), input?.limit ?? 50);
  });

  // ---------- photocraft ----------
  handle(CH.photocraftStatus, (force?: boolean) => ctx.photocraft.status(force === true));
  handle(CH.photocraftSetPath, (input: { path: string | null }) => ctx.photocraft.setPath(input?.path ?? null));
  handle(CH.photocraftRedetect, () => ctx.photocraft.redetect());
  handle(CH.photocraftBeginEdit, (input: PhotoCraftBeginInput) => ctx.photocraft.beginEdit(input));
  handle(CH.photocraftPullLatest, (input: PhotoCraftPullInput) => ctx.photocraft.pullLatest(input));
  handle(CH.photocraftListSessions, (projectId?: string) => ctx.photocraft.listSessions(optionalString(projectId)));
  handle(CH.photocraftBindResult, (input: PhotoCraftBindInput) => ctx.photocraft.bindResult(input));
  handle(CH.photocraftOpenDownloadPage, () => ctx.photocraft.openDownloadPage());
}
