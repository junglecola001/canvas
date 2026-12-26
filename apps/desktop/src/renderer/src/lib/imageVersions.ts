import type { ImageNode } from '@canvas/canvas-core';
import { t } from '../i18n';
import { formatTime } from './format';

export interface DisplayVersion {
  index: number;
  label: string;
  time: string;
  assetId: string | null;
}

/**
 * 图片节点版本显示规则：
 * - 普通图片节点：index 0 是「原图」，之后是 PhotoCraft 追加的 v1、v2…
 * - PhotoCraft 子节点（origin = photocraft-edit）：节点本身保存的是会话的第一个修改版本 v1，
 *   versions 里依次是后续的 v2、v3…
 */
export function imageVersionList(node: ImageNode): DisplayVersion[] {
  const isEditChild = node.data.origin === 'photocraft-edit';
  const baseLabel = isEditChild ? (node.data.displayName ?? t('inspector.versionLabel', { n: 1 })) : t('inspector.versionOriginal');
  const entries: DisplayVersion[] = [{ index: 0, label: baseLabel, time: '', assetId: node.data.assetId ?? null }];
  node.data.versions.forEach((version, idx) => {
    entries.push({
      index: idx + 1,
      label: version.label ?? t('inspector.versionLabel', { n: isEditChild ? idx + 2 : idx + 1 }),
      time: formatTime(version.createdAt),
      assetId: version.assetId
    });
  });
  return entries;
}

export function imageVersionBadge(node: ImageNode): { label: string; position: number; total: number } {
  const total = 1 + node.data.versions.length;
  const current = node.data.currentVersion;
  if (current === 0) {
    return {
      label: node.data.origin === 'photocraft-edit' ? t('node.image.versionN', { n: 1 }) : t('node.image.versionBase'),
      position: 1,
      total
    };
  }
  return { label: t('node.image.versionN', { n: current }), position: current + 1, total };
}
