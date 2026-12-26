import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { FolderEntryStatus } from '../../shared/api';
import { isSupportedImageFileName, probeImageFile } from '../assets/imageCodec';

/** 判断某个真实路径是否位于根目录（真实路径）之内，包含根目录本身。Windows 下大小写不敏感。 */
function isRealPathWithin(realRoot: string, candidateReal: string): boolean {
  const insensitive = process.platform === 'win32';
  const root = insensitive ? realRoot.toLowerCase() : realRoot;
  const candidate = insensitive ? candidateReal.toLowerCase() : candidateReal;
  if (candidate === root) return true;
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface ScannedEntry {
  relPath: string;
  name: string;
  size: number;
  mtimeMs: number;
  width: number | null;
  height: number | null;
  format: string | null;
  status: FolderEntryStatus;
  reason: string | null;
}

export interface ScanOptions {
  recursive?: boolean;
  onProgress?: (scanned: number) => void;
  /** 并发探测数（读文件头很轻，默认 4）。 */
  concurrency?: number;
}

const IGNORED_FILE_PATTERNS = [/^~\$/, /\.tmp$/i, /^\./, /^thumbs\.db$/i, /^desktop\.ini$/i, /^\.ds_store$/i, /^ehthumbs\.db$/i];

export function shouldIgnoreFileName(name: string): boolean {
  return IGNORED_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

/** Windows 下判断目录项是否为符号链接/重解析点（junction 在 Node 中表现为 symlink）。 */
async function isLinkLike(entryPath: string): Promise<boolean> {
  try {
    const info = await lstat(entryPath);
    if (info.isSymbolicLink()) return true;
    const maybeAttributes = (info as unknown as { fileAttributes?: number }).fileAttributes;
    if (process.platform === 'win32' && typeof maybeAttributes === 'number') {
      // FILE_ATTRIBUTE_REPARSE_POINT = 0x400
      if ((maybeAttributes & 0x400) !== 0) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * 扫描文件夹：只读取文件头获取尺寸（懒缩略图由协议层按需生成）。
 * - 不跟随符号链接/重解析点；
 * - 忽略隐藏文件、临时文件、锁文件；
 * - 单个坏文件只记录原因，不中断整体扫描。
 */
export async function scanFolder(root: string, opts?: ScanOptions): Promise<ScannedEntry[]> {
  const recursive = opts?.recursive ?? false;
  const concurrency = Math.max(1, opts?.concurrency ?? 4);
  const files: Array<{ absPath: string; relPath: string; name: string }> = [];
  let realRoot = root;
  try {
    realRoot = await realpath(root);
  } catch {
    return [];
  }

  const walk = async (dir: string, relDir: string): Promise<void> => {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const name = dirent.name;
      const absPath = path.join(dir, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      if (await isLinkLike(absPath)) continue;
      if (dirent.isDirectory()) {
        if (!recursive || name.startsWith('.') || name.startsWith('$')) continue;
        // 二次保护：目录的真实路径必须仍在根目录内（防止重解析点/联接点逃逸）
        try {
          const realSub = await realpath(absPath);
          if (!isRealPathWithin(realRoot, realSub)) continue;
        } catch {
          continue;
        }
        await walk(absPath, relPath);
        continue;
      }
      if (!dirent.isFile()) continue;
      if (shouldIgnoreFileName(name)) continue;
      if (!isSupportedImageFileName(name)) continue;
      files.push({ absPath, relPath, name });
    }
  };

  await walk(root, '');
  files.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'));

  const results: ScannedEntry[] = new Array(files.length);
  let cursor = 0;
  let scanned = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const file = files[index];
      if (!file) return;
      try {
        const info = await lstat(file.absPath);
        const probed = await probeImageFile(file.absPath);
        results[index] = {
          relPath: file.relPath,
          name: file.name,
          size: info.size,
          mtimeMs: Math.round(info.mtimeMs),
          width: probed.width,
          height: probed.height,
          format: probed.format,
          status: probed.status,
          reason: probed.reason
        };
      } catch (error) {
        results[index] = {
          relPath: file.relPath,
          name: file.name,
          size: 0,
          mtimeMs: 0,
          width: null,
          height: null,
          format: null,
          status: 'decode_failed',
          reason: error instanceof Error && /ENOENT/.test(error.message) ? '文件已不存在' : '读取失败'
        };
      }
      scanned += 1;
      if (opts?.onProgress && (scanned % 25 === 0 || scanned === files.length)) opts.onProgress(scanned);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, files.length)) }, () => worker()));
  return results.filter(Boolean);
}

/** 增量探测单个文件（监听事件使用）。文件不存在时返回 null。 */
export async function probeSingleFile(root: string, relPath: string): Promise<ScannedEntry | null> {
  const name = relPath.split('/').pop() ?? relPath;
  if (shouldIgnoreFileName(name) || !isSupportedImageFileName(name)) return null;
  const absPath = path.join(root, ...relPath.split('/'));
  try {
    const info = await lstat(absPath);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const probed = await probeImageFile(absPath);
    return {
      relPath,
      name,
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs),
      width: probed.width,
      height: probed.height,
      format: probed.format,
      status: probed.status,
      reason: probed.reason
    };
  } catch {
    return null;
  }
}
