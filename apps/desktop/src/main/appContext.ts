import { builtinPacks } from '@canvas/prompt-packs';
import { ensureWorkspaceDirs, resolveWorkspacePaths, type PathOverrides, type WorkspacePaths } from './env';
import { createLogger, silentLogger, type Logger } from './logger';
import { openDatabase, migrateDatabase, type Db } from './db/database';
import { AssetStore } from './assets/assetStore';
import { ThumbnailService } from './assets/thumbs';
import { runStorageCleanup } from './assets/storageCleanup';
import { FolderService } from './folders/folderService';
import { PromptService } from './prompts/promptService';
import { ProviderService } from './providers/providerService';
import { GenerationService } from './generation/generationService';
import { ProjectService } from './projects/projectService';
import { PhotoCraftService, type PhotoCraftServiceDeps } from './photocraft/photocraftService';
import { ConfigStore } from './settings/configStore';
import { InsecureBase64Cipher, SecretStore, type SecretCipher } from './secrets/secretStore';
import type { EventSink } from './events';
import type { GcResult } from '../shared/api';
import type { generateWithOpenAiCompatible } from './generation/openaiProvider';

export interface AppContextOptions extends PathOverrides {
  events: EventSink;
  cipher?: SecretCipher;
  logger?: Logger;
  /** 是否启用文件系统监听（测试可关闭）。 */
  watchFolders?: boolean;
  watchPhotocraft?: boolean;
  now?: () => Date;
  appVersion?: string;
  autoRecoverGeneration?: boolean;
  /** 是否在后台定时执行存储清理（默认仅生产入口开启；测试传 dataDir 时默认关闭）。 */
  autoMaintenance?: boolean;
  fetchImpl?: typeof fetch;
  providerImpl?: typeof generateWithOpenAiCompatible;
  photoCraft?: Partial<Pick<PhotoCraftServiceDeps, 'detect' | 'spawnImpl' | 'clientFactory' | 'isProcessAlive' | 'openExternal' | 'waitForInstanceMs' | 'pullWaitMs' | 'applyAcl'>>;
}

export interface AppContext {
  paths: WorkspacePaths;
  db: Db;
  secrets: SecretStore;
  assets: AssetStore;
  thumbs: ThumbnailService;
  folders: FolderService;
  prompts: PromptService;
  providers: ProviderService;
  generation: GenerationService;
  projects: ProjectService;
  photocraft: PhotoCraftService;
  config: ConfigStore;
  events: EventSink;
  logger: Logger;
  gc(): Promise<GcResult>;
  cleanupStorage(): Promise<GcResult>;
  dispose(): void;
}

/**
 * 主进程组合根：把数据库、素材库、文件夹、提示词、渠道、生成队列、项目与 PhotoCraft 服务装配起来。
 * Electron 入口与集成测试共用同一份装配逻辑。
 */
export function createAppContext(options: AppContextOptions): AppContext {
  const paths = resolveWorkspacePaths({ dataDir: options.dataDir, configDir: options.configDir });
  ensureWorkspaceDirs(paths);
  const now = options.now ?? (() => new Date());
  const logger = options.logger ?? (options.dataDir ? silentLogger : createLogger(paths.logsDir));
  const config = new ConfigStore(paths.configPath);
  const db = openDatabase(paths.dbPath);
  try {
    migrateDatabase(db, { dbPath: paths.dbPath });
  } catch (error) {
    db.close();
    throw error;
  }
  const secrets = new SecretStore(paths.secretsDir, options.cipher ?? new InsecureBase64Cipher());
  const assets = new AssetStore(db, paths, logger, now);
  const thumbs = new ThumbnailService(paths);
  const folders = new FolderService({ db, paths, events: options.events, logger, now, watch: options.watchFolders });
  const prompts = new PromptService(db, builtinPacks, now);
  const providers = new ProviderService(db, secrets, logger, now, options.fetchImpl);
  const generation = new GenerationService({
    db,
    assets,
    providers,
    folders,
    events: options.events,
    logger,
    now,
    getConcurrency: () => config.get().concurrency,
    getOutputDir: () => config.get().outputDir,
    providerImpl: options.providerImpl,
    autoRecover: options.autoRecoverGeneration
  });
  const projects = new ProjectService({
    db,
    assets,
    logger,
    now,
    appVersion: options.appVersion,
    resolvePromptPack: (packId) => prompts.getPack(packId)
  });
  const photocraft = new PhotoCraftService({
    db,
    paths,
    assets,
    folders,
    events: options.events,
    logger,
    now,
    getConfiguredPath: () => config.get().photoCraftPath,
    setConfiguredPath: (exePath) => {
      config.update({ photoCraftPath: exePath });
    },
    watch: options.watchPhotocraft,
    ...options.photoCraft
  });

  const cleanupStorage = (): Promise<GcResult> =>
    runStorageCleanup({ db, paths, assets, retentionDays: config.get().retentionDays, now, logger });

  const autoMaintenance = options.autoMaintenance ?? !options.dataDir;
  let maintenanceTimer: NodeJS.Timeout | null = null;
  let maintenanceRunning = false;
  const runMaintenance = (): void => {
    if (maintenanceRunning) return;
    maintenanceRunning = true;
    void cleanupStorage()
      .catch((error) => {
        logger.warn('storage.maintenance_failed', { message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        maintenanceRunning = false;
      });
  };
  if (autoMaintenance) {
    const startupTimer = setTimeout(runMaintenance, 1500);
    startupTimer.unref?.();
    maintenanceTimer = setInterval(runMaintenance, 30 * 60 * 1000);
    maintenanceTimer.unref?.();
  }

  return {
    paths,
    db,
    secrets,
    assets,
    thumbs,
    folders,
    prompts,
    providers,
    generation,
    projects,
    photocraft,
    config,
    events: options.events,
    logger,
    gc: cleanupStorage,
    cleanupStorage,
    dispose: () => {
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      photocraft.dispose();
      generation.dispose();
      folders.dispose();
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // ignore
      }
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  };
}
