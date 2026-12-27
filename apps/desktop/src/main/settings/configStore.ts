import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PANEL_WIDTH_LIMITS, type Config, type ThemeMode } from '../../shared/api';

export const DEFAULT_CONFIG: Config = {
  theme: 'system',
  language: 'zh-CN',
  photoCraftPath: null,
  outputDir: null,
  retentionDays: 7,
  concurrency: 2,
  leftPanelWidth: 336,
  inspectorWidth: 312,
  lastProjectId: null,
  lastGeneration: { providerId: null, model: '', size: '1024x1024', n: 1 },
  window: { width: 1440, height: 900 }
};

export { PANEL_WIDTH_LIMITS };

const THEMES: ThemeMode[] = ['light', 'dark', 'system'];

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? Math.round(value) : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/** 把任意输入规范化成合法 Config，避免脏数据让应用无法启动。 */
export function sanitizeConfig(raw: unknown): Config {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<Config>;
  const last = (input.lastGeneration && typeof input.lastGeneration === 'object' ? input.lastGeneration : {}) as Partial<Config['lastGeneration']>;
  const win = (input.window && typeof input.window === 'object' ? input.window : {}) as Partial<Config['window']>;
  return {
    theme: THEMES.includes(input.theme as ThemeMode) ? (input.theme as ThemeMode) : DEFAULT_CONFIG.theme,
    language: 'zh-CN',
    photoCraftPath: typeof input.photoCraftPath === 'string' && input.photoCraftPath.trim() ? input.photoCraftPath.trim() : null,
    outputDir: typeof input.outputDir === 'string' && input.outputDir.trim() ? input.outputDir.trim() : null,
    retentionDays: clampInt(input.retentionDays, 0, 365, DEFAULT_CONFIG.retentionDays),
    concurrency: clampInt(input.concurrency, 1, 6, DEFAULT_CONFIG.concurrency),
    leftPanelWidth: clampInt(input.leftPanelWidth, PANEL_WIDTH_LIMITS.left.min, PANEL_WIDTH_LIMITS.left.max, DEFAULT_CONFIG.leftPanelWidth),
    inspectorWidth: clampInt(input.inspectorWidth, PANEL_WIDTH_LIMITS.inspector.min, PANEL_WIDTH_LIMITS.inspector.max, DEFAULT_CONFIG.inspectorWidth),
    lastProjectId: typeof input.lastProjectId === 'string' && input.lastProjectId ? input.lastProjectId : null,
    lastGeneration: {
      providerId: typeof last.providerId === 'string' && last.providerId ? last.providerId : null,
      model: typeof last.model === 'string' ? last.model.slice(0, 120) : '',
      size: typeof last.size === 'string' && last.size ? last.size.slice(0, 40) : DEFAULT_CONFIG.lastGeneration.size,
      n: clampInt(last.n, 1, 8, DEFAULT_CONFIG.lastGeneration.n)
    },
    window: {
      width: clampInt(win.width, 1024, 4096, DEFAULT_CONFIG.window.width),
      height: clampInt(win.height, 680, 3000, DEFAULT_CONFIG.window.height)
    }
  };
}

export class ConfigStore {
  private config: Config;

  constructor(private readonly filePath: string) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.config = this.readFromDisk();
  }

  private readFromDisk(): Config {
    try {
      if (existsSync(this.filePath)) {
        return sanitizeConfig(JSON.parse(readFileSync(this.filePath, 'utf8')));
      }
    } catch {
      // 配置损坏时退回默认值（配置只含非敏感偏好）
    }
    return sanitizeConfig({});
  }

  get(): Config {
    return structuredClone(this.config);
  }

  private persist(): void {
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.config, null, 2)}\n`, 'utf8');
    renameSync(tmp, this.filePath);
  }

  update(patch: Partial<Config>): Config {
    const merged = {
      ...this.config,
      ...patch,
      lastGeneration: { ...this.config.lastGeneration, ...(patch.lastGeneration ?? {}) },
      window: { ...this.config.window, ...(patch.window ?? {}) }
    };
    this.config = sanitizeConfig(merged);
    this.persist();
    return this.get();
  }
}
