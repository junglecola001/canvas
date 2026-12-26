import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../errors';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 把相对路径统一成正斜杠形式（保留原始大小写）。 */
export function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * 校验相对路径：拒绝绝对路径、盘符、`..`、空段、控制字符、Windows 保留名与尾部点/空格。
 * 返回规范化后的相对路径（正斜杠）。
 */
export function assertSafeRelPath(relPath: string): string {
  if (typeof relPath !== 'string') throw new AppError('path_forbidden', '路径无效');
  const normalized = normalizeRelPath(relPath);
  if (!normalized || normalized.length > 1024) throw new AppError('path_forbidden', '路径为空或过长');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new AppError('path_forbidden', '不允许使用绝对路径');
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) throw new AppError('path_forbidden', '路径包含非法字符');
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new AppError('path_forbidden', '路径包含非法的相对段');
    }
    if (/[<>:"|?*]/.test(segment)) throw new AppError('path_forbidden', '路径包含非法字符');
    if (/[. ]$/.test(segment) || WINDOWS_RESERVED.test(segment)) {
      throw new AppError('path_forbidden', '路径包含 Windows 保留名称');
    }
  }
  return segments.join('/');
}

/** 判断 candidate 是否位于 root 目录之内（不包含 root 本身）。Windows 下大小写不敏感。 */
export function isPathInside(root: string, candidate: string): boolean {
  const caseInsensitive = process.platform === 'win32';
  const normalizedRoot = caseInsensitive ? path.resolve(root).toLowerCase() : path.resolve(root);
  const normalizedCandidate = caseInsensitive ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const rel = path.relative(normalizedRoot, normalizedCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 把已注册文件夹的相对路径解析成绝对路径，并做二次校验：
 * 1. 相对路径本身合法；2. 规范化后仍在根目录内；3. realpath 后（解析符号链接/重解析点）仍在根目录内。
 */
export async function resolveFolderFilePath(rootCanonical: string, relPath: string): Promise<{ absolutePath: string; relPath: string }> {
  const safeRel = assertSafeRelPath(relPath);
  const candidate = path.resolve(rootCanonical, ...safeRel.split('/'));
  if (!isPathInside(rootCanonical, candidate)) {
    throw new AppError('path_forbidden', '路径越出了文件夹根目录');
  }
  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = await realpath(rootCanonical);
  } catch {
    throw new AppError('folder_unavailable', '文件夹不可用（可能已被移动或删除）');
  }
  try {
    realCandidate = await realpath(candidate);
  } catch {
    throw new AppError('folder_file_missing', '文件不存在或已被移动');
  }
  if (!isPathInside(realRoot, realCandidate)) {
    throw new AppError('path_forbidden', '路径通过链接越出了文件夹根目录');
  }
  return { absolutePath: realCandidate, relPath: safeRel };
}
