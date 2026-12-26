/**
 * 自定义 asset:// 协议的 URL 构造。
 * 前端只拿得到这类能力 URL，不能通过 URL 传入任意文件路径。
 */
export function encodeRelPath(relPath: string): string {
  return relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function assetUrl(assetId: string): string {
  return `asset://local/asset/${encodeURIComponent(assetId)}`;
}

export function assetThumbUrl(assetId: string, size = 256): string {
  return `asset://local/thumb/${encodeURIComponent(assetId)}?s=${size}`;
}

export function folderFileUrl(folderId: string, relPath: string, version?: number | string): string {
  const suffix = version !== undefined ? `?v=${encodeURIComponent(String(version))}` : '';
  return `asset://local/folder-file/${encodeURIComponent(folderId)}/${encodeRelPath(relPath)}${suffix}`;
}

export function folderThumbUrl(folderId: string, relPath: string, version?: number | string): string {
  const suffix = version !== undefined ? `?v=${encodeURIComponent(String(version))}` : '';
  return `asset://local/folder-thumb/${encodeURIComponent(folderId)}/${encodeRelPath(relPath)}${suffix}`;
}
