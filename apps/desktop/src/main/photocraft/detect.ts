import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PhotoCraftStatus, PhotoCraftStatusKind } from '../../shared/api';

const execFileAsync = promisify(execFile);

/** 已验证可用的最低版本（按 PhotoCraft 0.24.x 文档实现，0.20 起使用当前控制协议）。 */
const MIN_SUPPORTED_MINOR = 20;
const TESTED_SERIES_NOTE = '按 PhotoCraft 0.24.x 控制协议文档实现（challenge 认证）';

export interface ExeValidation {
  ok: boolean;
  reason?: string;
}

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: boolean;
}

export function parseSemver(raw: string | null | undefined): Semver | null {
  if (!raw) return null;
  const match = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(raw);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: Boolean(match[4])
  };
}

/** 检查文件存在、是 PE 可执行文件且文件名符合 PhotoCraft 预期。 */
export async function validatePhotoCraftExecutable(exePath: string): Promise<ExeValidation> {
  if (!exePath || typeof exePath !== 'string') return { ok: false, reason: '未提供路径' };
  let info;
  try {
    info = statSync(exePath);
  } catch {
    return { ok: false, reason: '文件不存在' };
  }
  if (!info.isFile()) return { ok: false, reason: '不是文件' };
  const base = path.basename(exePath).toLowerCase();
  if (!base.endsWith('.exe') || !base.includes('photocraft')) {
    return { ok: false, reason: '文件名不是 PhotoCraft 可执行文件（PhotoCraft.exe）' };
  }
  try {
    const handle = await open(exePath, 'r');
    try {
      const header = Buffer.alloc(2);
      const { bytesRead } = await handle.read(header, 0, 2, 0);
      if (bytesRead < 2 || header[0] !== 0x4d || header[1] !== 0x5a) {
        return { ok: false, reason: '不是有效的 Windows PE 可执行文件' };
      }
    } finally {
      await handle.close();
    }
  } catch {
    return { ok: false, reason: '无法读取文件' };
  }
  return { ok: true };
}

/** 尝试运行 `PhotoCraft.exe --version` 读取版本号（失败返回 null，不阻塞检测）。 */
export async function readExeVersion(exePath: string, timeoutMs = 2500): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(exePath, ['--version'], { timeout: timeoutMs, windowsHide: true });
    const text = `${stdout ?? ''}\n${stderr ?? ''}`;
    const match = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(text);
    return match ? match[0] : null;
  } catch (error) {
    const withOutput = error as { stdout?: string; stderr?: string };
    const text = `${withOutput?.stdout ?? ''}\n${withOutput?.stderr ?? ''}`;
    const match = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(text);
    return match ? match[0] : null;
  }
}

async function queryRegistryAppPath(): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const keys = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\PhotoCraft.exe',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\PhotoCraft.exe'
  ];
  for (const key of keys) {
    try {
      const { stdout } = await execFileAsync('reg', ['query', key, '/ve'], { timeout: 2000, windowsHide: true });
      const match = /REG_SZ\s+(.+?\.exe)\s*$/im.exec(stdout ?? '');
      if (match?.[1]) {
        const candidate = match[1].trim().replace(/^"|"$/g, '');
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      // 键不存在或 reg 不可用
    }
  }
  return null;
}

export function defaultCommonPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const local = env.LOCALAPPDATA ?? '';
  const programFiles = env.PROGRAMFILES ?? env.ProgramW6432 ?? '';
  const programFilesX86 = env['PROGRAMFILES(X86)'] ?? '';
  const bases = [local ? path.join(local, 'Programs', 'PhotoCraft', 'PhotoCraft.exe') : '', local ? path.join(local, 'PhotoCraft', 'PhotoCraft.exe') : ''];
  if (programFiles) {
    bases.push(path.join(programFiles, 'PhotoCraft', 'PhotoCraft.exe'), path.join(programFiles, 'PhotoCraft', 'bin', 'PhotoCraft.exe'));
  }
  if (programFilesX86) bases.push(path.join(programFilesX86, 'PhotoCraft', 'PhotoCraft.exe'));
  return bases.filter(Boolean);
}

export interface DetectOptions {
  env?: NodeJS.ProcessEnv;
  queryRegistry?: () => Promise<string | null>;
  probeVersion?: (exePath: string) => Promise<string | null>;
  commonPaths?: string[];
  validate?: (exePath: string) => Promise<ExeValidation>;
}

async function evaluate(exePath: string, source: PhotoCraftStatus['source'], opts: DetectOptions): Promise<PhotoCraftStatus> {
  const validate = opts.validate ?? validatePhotoCraftExecutable;
  const validation = await validate(exePath);
  if (!validation.ok) {
    return {
      status: 'invalid',
      path: exePath,
      version: null,
      source,
      message: `路径无效：${validation.reason ?? '不是有效的 PhotoCraft 可执行文件'}`,
      controlNote: TESTED_SERIES_NOTE
    };
  }
  const probe = opts.probeVersion ?? ((exe: string) => readExeVersion(exe));
  const version = await probe(exePath);
  const parsed = parseSemver(version);
  if (parsed && (parsed.major < 1 && parsed.minor < MIN_SUPPORTED_MINOR)) {
    return {
      status: 'incompatible',
      path: exePath,
      version,
      source,
      message: `检测到 PhotoCraft ${version}，版本过旧（需要 0.${MIN_SUPPORTED_MINOR}+）。可继续尝试直接打开文件 + 文件监听降级模式。`,
      controlNote: TESTED_SERIES_NOTE
    };
  }
  const kind: PhotoCraftStatusKind = 'ready';
  return {
    status: kind,
    path: exePath,
    version,
    source,
    message: version ? `已就绪（PhotoCraft ${version}）` : '已就绪（未读取到版本号，将使用保守模式）',
    controlNote: version && parsed
      ? `${TESTED_SERIES_NOTE}${parsed.minor !== 24 ? `；当前版本 0.${parsed.minor}.x 未在测试矩阵中，如控制通道失败会自动降级` : ''}`
      : TESTED_SERIES_NOTE
  };
}

/**
 * 检测顺序：用户显式设置的路径 → 注册表 App Paths → 常见安装目录。
 * 用户显式设置的路径无效时直接报告 invalid（便于用户修正），不会静默换成其他安装。
 */
export async function detectPhotoCraft(configuredPath: string | null | undefined, opts?: DetectOptions): Promise<PhotoCraftStatus> {
  const options = opts ?? {};
  const env = options.env ?? process.env;
  if (configuredPath && configuredPath.trim()) {
    const trimmed = configuredPath.trim();
    if (!existsSync(trimmed)) {
      return {
        status: 'invalid',
        path: trimmed,
        version: null,
        source: 'config',
        message: '已配置的 PhotoCraft 路径不存在，请重新选择可执行文件',
        controlNote: TESTED_SERIES_NOTE
      };
    }
    return evaluate(trimmed, 'config', options);
  }
  const registry = await (options.queryRegistry ?? queryRegistryAppPath)();
  if (registry) return evaluate(registry, 'registry', options);
  const common = options.commonPaths ?? defaultCommonPaths(env);
  for (const candidate of common) {
    if (existsSync(candidate)) return evaluate(candidate, 'common', options);
  }
  return {
    status: 'not_installed',
    path: null,
    version: null,
    source: null,
    message: '未检测到 PhotoCraft。请先安装 PhotoCraft，或在设置中手动选择 PhotoCraft.exe。',
    controlNote: TESTED_SERIES_NOTE
  };
}
