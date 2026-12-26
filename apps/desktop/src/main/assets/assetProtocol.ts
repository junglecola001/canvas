import { readFile } from 'node:fs/promises';
import { AppError } from '../errors';
import type { Logger } from '../logger';
import type { FolderService } from '../folders/folderService';
import type { AssetStore } from './assetStore';
import type { ThumbnailService } from './thumbs';

export interface AssetProtocolDeps {
  assets: AssetStore;
  thumbs: ThumbnailService;
  folders: FolderService;
  logger?: Logger;
}

const MIME_BY_FORMAT: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tiff: 'image/tiff',
  bmp: 'image/bmp'
};

function textResponse(status: number, message: string): Response {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function binaryResponse(bytes: Uint8Array, mime: string, cacheControl: string): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function parseSegments(url: URL): string[] {
  return url.pathname
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

function parseSize(raw: string | null): number {
  const num = Number(raw ?? 256);
  if (!Number.isFinite(num)) return 256;
  return Math.min(1024, Math.max(64, Math.round(num)));
}

/**
 * 处理 asset://local/... 请求。只识别以下路由，绝不接受任意文件路径：
 * - /asset/<assetId>                         素材库原图
 * - /thumb/<assetId>?s=256                   素材库缩略图
 * - /folder-thumb/<folderId>/<relPath>?s=256 已注册文件夹内已索引图片的缩略图
 * - /folder-file/<folderId>/<relPath>        已注册文件夹内已索引图片的原图（只读）
 */
export async function handleAssetRequest(deps: AssetProtocolDeps, rawUrl: string): Promise<Response> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return textResponse(400, 'bad request');
  }
  const segments = parseSegments(url);
  const route = segments[0];
  try {
    if (route === 'asset' && segments.length === 2) {
      const assetId = segments[1] as string;
      const row = deps.assets.getRow(assetId);
      if (!row) return textResponse(404, 'asset not found');
      const bytes = await readFile(deps.assets.resolvePath(assetId));
      return binaryResponse(bytes, row.mime, 'private, max-age=31536000, immutable');
    }
    if (route === 'thumb' && segments.length === 2) {
      const assetId = segments[1] as string;
      if (!deps.assets.getRow(assetId)) return textResponse(404, 'asset not found');
      const file = await deps.thumbs.assetThumb(deps.assets, assetId, parseSize(url.searchParams.get('s')));
      const bytes = await readFile(file);
      return binaryResponse(bytes, 'image/jpeg', 'private, max-age=300');
    }
    if (route === 'folder-thumb' && segments.length >= 3) {
      const folderId = segments[1] as string;
      const relPath = segments.slice(2).join('/');
      const entry = deps.folders.getEntryRow(folderId, relPath);
      if (!entry || entry.status !== 'ok') return textResponse(404, 'entry not found');
      const size = parseSize(url.searchParams.get('s'));
      const file = await deps.thumbs.folderThumb(
        folderId,
        entry.rel_path,
        entry.mtime_ms,
        async () => (await deps.folders.readIndexedBytes(folderId, entry.rel_path)).bytes,
        size
      );
      const bytes = await readFile(file);
      return binaryResponse(bytes, 'image/jpeg', 'private, max-age=300');
    }
    if (route === 'folder-file' && segments.length >= 3) {
      const folderId = segments[1] as string;
      const relPath = segments.slice(2).join('/');
      const { bytes, entry } = await deps.folders.readIndexedBytes(folderId, relPath);
      const mime = (entry.format && MIME_BY_FORMAT[entry.format]) || 'application/octet-stream';
      return binaryResponse(bytes, mime, 'private, max-age=30');
    }
    return textResponse(404, 'not found');
  } catch (error) {
    if (error instanceof AppError) {
      const status = error.code === 'path_forbidden' ? 403 : error.code.endsWith('missing') || error.code.endsWith('not_found') ? 404 : 400;
      if (status >= 500) deps.logger?.warn('asset_protocol.error', { route, code: error.code });
      return textResponse(status, error.message);
    }
    deps.logger?.warn('asset_protocol.failed', { route, message: error instanceof Error ? error.message : String(error) });
    return textResponse(404, 'not available');
  }
}
