import { builtinPacks } from '@canvas/prompt-packs';
import { ensureWorkspaceDirs, resolveWorkspacePaths, type PathOverrides, type WorkspacePaths } from './env';
import { createLogger, silentLogger, type Logger } from './logger';
import { openDatabase, migrateDatabase, type Db } from './db/database';
import { AssetStore } from './assets/assetStore';
import { ThumbnailService } from './assets/thumbs';
import { runAssetGc } from './assets/gcService';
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
    gc: () => runAssetGc({ db, assets, retentionDays: config.get().retentionDays, now }),
    dispose: () => {
      photocraft.dispose();
      generation.dispose();
      folders.dispose();
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  };
}
