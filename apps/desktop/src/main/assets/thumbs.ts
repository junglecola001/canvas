import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { WorkspacePaths } from '../env';
import { parseAssetId, type AssetStore } from './assetStore';
import { createThumbnailJPEG } from './imageCodec';

/** 极简并发闸门：限制同时解码的缩略图数量，避免占满机械硬盘。 */
class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

/**
 * 缩略图缓存（可重建）：thumbs/asset/<hash>_<size>.jpg 与 thumbs/folder/<sha1(指纹)>.jpg。
 * 按需懒生成，同一目标只生成一次。
 */
export class ThumbnailService {
  private readonly semaphore: Semaphore;
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(
    private readonly paths: WorkspacePaths,
    maxConcurrent = 3
  ) {
    this.semaphore = new Semaphore(Math.max(1, maxConcurrent));
  }

  private async ensure(cachePath: string, generate: () => Promise<Uint8Array>): Promise<string> {
    if (existsSync(cachePath)) return cachePath;
    const running = this.inflight.get(cachePath);
    if (running) return running;
    const task = this.semaphore
      .run(async () => {
        if (existsSync(cachePath)) return cachePath;
        const bytes = await generate();
        await mkdir(dirname(cachePath), { recursive: true });
        const tmp = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        await writeFile(tmp, bytes);
        try {
          await rename(tmp, cachePath);
        } catch {
          await unlink(tmp).catch(() => undefined);
          if (!existsSync(cachePath)) throw new Error('缩略图写入失败');
        }
        return cachePath;
      })
      .finally(() => {
        this.inflight.delete(cachePath);
      });
    this.inflight.set(cachePath, task);
    return task;
  }

  /** 获取/生成素材缩略图路径。 */
  async assetThumb(assetStore: AssetStore, assetId: string, size = 256): Promise<string> {
    const hash = parseAssetId(assetId);
    if (!hash) throw new Error('无效的素材 id');
    const safeSize = Math.min(1024, Math.max(64, Math.round(size / 64) * 64));
    const cachePath = join(this.paths.thumbsDir, 'asset', hash.slice(0, 2), `${hash}_${safeSize}.jpg`);
    return this.ensure(cachePath, async () => {
      const bytes = await assetStore.readBytes(assetId);
      return createThumbnailJPEG(bytes, safeSize);
    });
  }

  /** 获取/生成文件夹图片缩略图路径（指纹由 folderId + relPath + mtimeMs 组成）。 */
  async folderThumb(folderId: string, relPath: string, mtimeMs: number, readBytes: () => Promise<Uint8Array>, size = 256): Promise<string> {
    const safeSize = Math.min(1024, Math.max(64, Math.round(size / 64) * 64));
    const fingerprint = createHash('sha1').update(`${folderId}|${relPath}|${mtimeMs}`).digest('hex');
    const cachePath = join(this.paths.thumbsDir, 'folder', fingerprint.slice(0, 2), `${fingerprint}_${safeSize}.jpg`);
    return this.ensure(cachePath, async () => {
      const bytes = await readBytes();
      return createThumbnailJPEG(bytes, safeSize);
    });
  }
}
