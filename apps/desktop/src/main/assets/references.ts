import { collectAssetIds, type ProjectDocument } from '@canvas/canvas-core';
import type { Db } from '../db/database';

function safeParse(text: string | null | undefined): any {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 收集当前仍被引用的全部素材 id：
 * 当前项目文档、生成任务（输入快照与输出）、PhotoCraft 编辑会话（源素材与版本）。
 * 未出现在集合中的素材才可能被 GC 清理。
 */
export function collectReferencedAssetIds(db: Db): Set<string> {
  const ids = new Set<string>();

  const projectRows = db.prepare('SELECT document_json FROM projects').all() as unknown as Array<{ document_json: string }>;
  for (const row of projectRows) {
    const doc = safeParse(row.document_json) as ProjectDocument | null;
    if (doc && Array.isArray(doc.nodes)) {
      try {
        for (const id of collectAssetIds(doc)) ids.add(id);
      } catch {
        // 损坏文档跳过，其素材可能被 GC；文档本身仍保留引用字符串
      }
    }
  }

  const jobRows = db.prepare('SELECT request_json, outputs_json FROM generation_jobs').all() as unknown as Array<{
    request_json: string;
    outputs_json: string;
  }>;
  for (const row of jobRows) {
    const request = safeParse(row.request_json);
    if (request && typeof request === 'object') {
      if (Array.isArray(request.snapshots)) {
        for (const snapshot of request.snapshots) {
          if (snapshot && typeof snapshot.assetId === 'string') ids.add(snapshot.assetId);
        }
      }
      if (Array.isArray(request.references)) {
        for (const ref of request.references) {
          if (ref && ref.kind === 'asset' && typeof ref.assetId === 'string') ids.add(ref.assetId);
        }
      }
    }
    const outputs = safeParse(row.outputs_json);
    if (Array.isArray(outputs)) {
      for (const output of outputs) {
        if (output && typeof output.assetId === 'string') ids.add(output.assetId);
      }
    }
  }

  const sessionRows = db.prepare('SELECT source_asset_id, versions_json FROM edit_sessions').all() as unknown as Array<{
    source_asset_id: string | null;
    versions_json: string;
  }>;
  for (const row of sessionRows) {
    if (row.source_asset_id) ids.add(row.source_asset_id);
    const versions = safeParse(row.versions_json);
    if (Array.isArray(versions)) {
      for (const version of versions) {
        if (version && typeof version.assetId === 'string') ids.add(version.assetId);
      }
    }
  }

  return ids;
}
