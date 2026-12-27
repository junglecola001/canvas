import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AssetRecord, AssetSourceKind, ExportAssetResult } from '../../shared/api';
import type { WorkspacePaths } from '../env';
import { AppError } from '../errors';
import type { Logger } from '../logger';
import type { Db } from '../db/database';
import { ImageCodecError, MAX_ASSET_BYTES, normalizeImageBytes, sha256Hex } from './imageCodec';
import { assetThumbUrl, assetUrl } from './urls';

export interface AssetRow {
  id: string;
  sha256: string;
  mime: string;
  ext: string;
  width: number;
  height: number;
  bytes: number;
  original_name: string | null;
  source_kind: string;
  source_path: string | null;
  created_at: string;
}

const ASSET_ID_PATTERN = /^sha256:([a-f0-9]{64})$/;

export function parseAssetId(assetId: string): string | null {
  const match = ASSET_ID_PATTERN.exec(assetId);
  return match ? (match[1] as string) : null;
}

export function toAssetRecord(row: AssetRow): AssetRecord {
  return {
    id: row.id,
    sha256: row.sha256,
    mime: row.mime,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    originalName: row.original_name,
    sourceKind: row.source_kind as AssetSourceKind,
    sourcePath: row.source_path ?? null,
    createdAt: row.created_at,
    url: assetUrl(row.id),
    thumbUrl: assetThumbUrl(row.id)
  };
}

function sanitizeOriginalName(name: string | null | undefined): string | null {
  if (!name) return null;
  const base = basename(name).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base ? base.slice(0, 200) : null;
}

/**
 * 内容寻址素材库：
 * 1. 校验并规范化图片字节 → 2. SHA-256 → 3. 写 assets/tmp → 4. 原子移动到最终路径 → 5. 写 SQLite。
 * 同一哈希只保存一份；所有读取都按 assetId 查询，绝不接受任意路径。
 */
export class AssetStore {
  private readonly pendingTempFiles = new Set<string>();
  private readonly pendingFinalFiles = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly paths: WorkspacePaths,
    private readonly logger?: Logger,
    private readonly now: () => Date = () => new Date()
  ) {
    mkdirSync(join(paths.assetsDir, 'tmp'), { recursive: true });
  }

  /** 正在写入的临时文件与目标文件路径（清理任务据此避免误删并发写入）。 */
  isPendingFile(filePath: string): boolean {
    const normalized = filePath.toLowerCase();
    for (const item of this.pendingTempFiles) {
      if (item.toLowerCase() === normalized) return true;
    }
    for (const item of this.pendingFinalFiles) {
      if (item.toLowerCase() === normalized) return true;
    }
    return false;
  }

  rowToRecord(row: AssetRow): AssetRecord {
    return toAssetRecord(row);
  }

  getRow(assetId: string): AssetRow | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as AssetRow | undefined;
    return row ?? null;
  }

  get(assetId: string): AssetRecord | null {
    const row = this.getRow(assetId);
    return row ? toAssetRecord(row) : null;
  }

  allRows(): AssetRow[] {
    return this.db.prepare('SELECT * FROM assets ORDER BY created_at ASC').all() as unknown as AssetRow[];
  }

  /** 计算素材文件在库内的最终路径（校验 id 格式）。 */
  finalPathFor(assetId: string, ext: string): string {
    const hash = parseAssetId(assetId);
    if (!hash) throw new AppError('asset_invalid_id', '无效的素材 id');
    return join(this.paths.assetsDir, 'sha256', hash.slice(0, 2), hash.slice(2, 4), `${hash}.${ext}`);
  }

  /** 解析素材文件路径；素材或文件缺失时抛出可理解的错误。 */
  resolvePath(assetId: string): string {
    if (!parseAssetId(assetId)) throw new AppError('asset_invalid_id', '无效的素材 id');
    const row = this.getRow(assetId);
    if (!row) throw new AppError('asset_missing', '素材不存在或已被清理');
    const file = this.finalPathFor(assetId, row.ext);
    if (!existsSync(file)) throw new AppError('asset_missing', '素材文件缺失');
    return file;
  }

  async readBytes(assetId: string): Promise<Buffer> {
    return readFile(this.resolvePath(assetId));
  }

  async ingestBytes(
    input: Uint8Array,
    opts: { sourceKind: AssetSourceKind; originalName?: string | null }
  ): Promise<AssetRecord> {
    let normalized;
    try {
      normalized = await normalizeImageBytes(input);
    } catch (error) {
      if (error instanceof ImageCodecError) {
        const code = error.reason === 'too_large' ? 'asset_too_large' : 'asset_invalid';
        throw new AppError(code, error.message);
      }
      throw new AppError('asset_invalid', '图片校验失败');
    }
    const sha256 = sha256Hex(normalized.bytes);
    const assetId = `sha256:${sha256}`;
    const existing = this.getRow(assetId);
    if (existing) return toAssetRecord(existing);

    const finalPath = this.finalPathFor(assetId, normalized.ext);
    const tmpPath = join(this.paths.assetsDir, 'tmp', `${randomBytes(12).toString('hex')}.tmp`);
    this.pendingTempFiles.add(tmpPath);
    this.pendingFinalFiles.add(finalPath);
    try {
      await writeFile(tmpPath, normalized.bytes);
      // 尽量把数据刷到磁盘，降低异常退出后的半成品概率
      try {
        const handle = await open(tmpPath, 'r+');
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch {
        // fsync 失败不阻塞流程
      }
      await mkdir(dirname(finalPath), { recursive: true });
      try {
        await rename(tmpPath, finalPath);
      } catch (error) {
        // Windows 上目标已存在（并发写入同内容）时 rename 可能失败
        if (existsSync(finalPath)) {
          await unlink(tmpPath).catch(() => undefined);
        } else {
          await unlink(tmpPath).catch(() => undefined);
          throw new AppError('asset_write_failed', '素材写入失败', error instanceof Error ? error.message : String(error));
        }
      }

      const createdAt = this.now().toISOString();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO assets (id, sha256, mime, ext, width, height, bytes, original_name, source_kind, source_path, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(
          assetId,
          sha256,
          normalized.mime,
          normalized.ext,
          normalized.width,
          normalized.height,
          normalized.bytes.length,
          sanitizeOriginalName(opts.originalName),
          opts.sourceKind,
          createdAt
        );
      const row = this.getRow(assetId);
      if (!row) throw new AppError('asset_write_failed', '素材登记失败');
      if (row.created_at !== createdAt) {
        // 其他并发流程已先登记同内容素材
        return toAssetRecord(row);
      }
      this.logger?.info('asset.ingested', { assetId, bytes: row.bytes, width: row.width, height: row.height, sourceKind: opts.sourceKind });
      return toAssetRecord(row);
    } finally {
      this.pendingTempFiles.delete(tmpPath);
      this.pendingFinalFiles.delete(finalPath);
    }
  }

  /** 从本机文件导入素材（只读源文件，复制为内容寻址副本）。 */
  async importFile(filePath: string, sourceKind: AssetSourceKind = 'upload'): Promise<AssetRecord> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new AppError('import_not_found', `文件不存在：${sanitizeOriginalName(filePath) ?? '未知文件'}`);
    }
    if (!info.isFile()) throw new AppError('import_invalid', '只能导入图片文件');
    if (info.size > MAX_ASSET_BYTES) throw new AppError('asset_too_large', '图片文件超过 64 MiB 上限');
    const bytes = await readFile(filePath);
    return this.ingestBytes(bytes, { sourceKind, originalName: filePath });
  }

  /** 记录/更新素材在用户输出文件夹中的源文件路径（生成结果保存或 PhotoCraft 写回时使用）。 */
  setSourcePath(assetId: string, sourcePath: string | null): AssetRecord | null {
    const row = this.getRow(assetId);
    if (!row) return null;
    const next = sourcePath?.trim() ? sourcePath.trim() : null;
    if ((row.source_path ?? null) !== next) {
      this.db.prepare('UPDATE assets SET source_path = ? WHERE id = ?').run(next, assetId);
    }
    const updated = this.getRow(assetId);
    return updated ? toAssetRecord(updated) : null;
  }

  async exportSave(assetId: string, destPath: string): Promise<ExportAssetResult> {
    if (!destPath || typeof destPath !== 'string') throw new AppError('export_invalid', '保存路径无效');
    const source = this.resolvePath(assetId);
    await mkdir(dirname(destPath), { recursive: true });
    await copyFile(source, destPath);
    const info = await stat(destPath);
    return { path: destPath, bytes: info.size };
  }

  /** 删除素材记录、文件与其缩略图缓存（仅在调用方确认无引用后使用）。 */
  async deleteAsset(assetId: string): Promise<number> {
    const row = this.getRow(assetId);
    if (!row) return 0;
    this.db.prepare('DELETE FROM assets WHERE id = ?').run(assetId);
    let freed = 0;
    try {
      await unlink(this.finalPathFor(assetId, row.ext));
      freed += row.bytes;
    } catch {
      // 文件不存在视为已删除
    }
    // 及时删除该素材的缩略图缓存
    try {
      const thumbDir = join(this.paths.thumbsDir, 'asset', row.sha256.slice(0, 2));
      const names = await readdir(thumbDir);
      for (const name of names) {
        if (!name.startsWith(`${row.sha256}_`)) continue;
        try {
          const info = await stat(join(thumbDir, name));
          await unlink(join(thumbDir, name));
          freed += info.size;
        } catch {
          // ignore
        }
      }
    } catch {
      // 缩略图目录不存在或无法访问时忽略
    }
    return freed;
  }
}
