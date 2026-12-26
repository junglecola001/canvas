import { mkdirSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

export const APP_ID = 'Canvas';

export interface WorkspacePaths {
  dataDir: string;
  configDir: string;
  logsDir: string;
  dbPath: string;
  assetsDir: string;
  thumbsDir: string;
  handoffDir: string;
  secretsDir: string;
  configPath: string;
}

export interface PathOverrides {
  dataDir?: string;
  configDir?: string;
}

/**
 * 数据目录布局（与 plan.md §5.1 一致）：
 * - %LOCALAPPDATA%\Canvas：workspace.db、assets、thumbs、handoff、logs、secrets
 * - %APPDATA%\Canvas\config.json：非敏感偏好
 * 测试与开发可用 CANVAS_DATA_DIR / CANVAS_CONFIG_DIR 或显式 overrides 覆盖。
 */
export function resolveWorkspacePaths(overrides?: PathOverrides): WorkspacePaths {
  const localBase = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
  const roamingBase = process.env.APPDATA || join(os.homedir(), 'AppData', 'Roaming');
  const dataDir = overrides?.dataDir ?? process.env.CANVAS_DATA_DIR ?? join(localBase, APP_ID);
  const configDir = overrides?.configDir ?? process.env.CANVAS_CONFIG_DIR ?? join(roamingBase, APP_ID);
  return {
    dataDir,
    configDir,
    logsDir: join(dataDir, 'logs'),
    dbPath: join(dataDir, 'workspace.db'),
    assetsDir: join(dataDir, 'assets'),
    thumbsDir: join(dataDir, 'thumbs'),
    handoffDir: join(dataDir, 'handoff'),
    secretsDir: join(dataDir, 'secrets'),
    configPath: join(configDir, 'config.json')
  };
}

export function ensureWorkspaceDirs(paths: WorkspacePaths): void {
  for (const dir of [paths.dataDir, paths.configDir, paths.logsDir, paths.assetsDir, paths.thumbsDir, paths.handoffDir, paths.secretsDir]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(join(paths.assetsDir, 'tmp'), { recursive: true });
  mkdirSync(join(paths.handoffDir, 'control'), { recursive: true });
  mkdirSync(join(paths.handoffDir, 'sessions'), { recursive: true });
}
