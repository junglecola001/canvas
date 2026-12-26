import type { GcResult } from '../../shared/api';
import type { Db } from '../db/database';
import type { AssetStore } from './assetStore';
import { collectReferencedAssetIds } from './references';

export interface GcOptions {
  db: Db;
  assets: AssetStore;
  retentionDays: number;
  now?: () => Date;
}

/**
 * 素材 GC：仅清理“没有任何引用”且“超过保留期”的素材；
 * 运行中的任务与编辑会话引用的素材由 collectReferencedAssetIds 保护，永不清理。
 */
export async function runAssetGc(opts: GcOptions): Promise<GcResult> {
  const now = opts.now ?? (() => new Date());
  const retentionDays = Math.max(0, Number.isFinite(opts.retentionDays) ? opts.retentionDays : 7);
  const cutoff = now().getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const referenced = collectReferencedAssetIds(opts.db);
  const rows = opts.assets.allRows();
  const result: GcResult = { scanned: rows.length, deletedAssets: 0, freedBytes: 0, keptReferenced: 0, keptRecent: 0 };
  for (const row of rows) {
    if (referenced.has(row.id)) {
      result.keptReferenced += 1;
      continue;
    }
    const created = Date.parse(row.created_at);
    if (Number.isFinite(created) && created > cutoff) {
      result.keptRecent += 1;
      continue;
    }
    const freed = await opts.assets.deleteAsset(row.id);
    result.deletedAssets += 1;
    result.freedBytes += freed;
  }
  return result;
}
