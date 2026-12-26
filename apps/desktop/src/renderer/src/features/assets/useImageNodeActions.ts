import { resolveImageRef, type ImageNode } from '@canvas/canvas-core';
import { api, errorMessage } from '../../lib/ipc';
import { t } from '../../i18n';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/tiff': 'tif',
  'image/bmp': 'bmp'
};

/** 另存为：把图片节点当前显示的素材导出到用户选择的位置（走系统保存对话框）。 */
export async function saveImageNodeAs(node: ImageNode): Promise<void> {
  const toast = useUiStore.getState().toast;
  const ref = resolveImageRef(node);
  if (!ref || ref.kind !== 'asset') {
    toast(t('photoCraft.exportFirst'), 'info');
    return;
  }
  try {
    const asset = await api.assetsGet(ref.assetId);
    const ext = MIME_EXTENSION[asset.mime] ?? 'png';
    const base = (node.data.displayName ?? `canvas-${ref.assetId.slice(-6)}`).replace(/\.[^.\\/]+$/, '') || 'canvas-image';
    const destPath = await api.chooseSavePath({
      title: t('node.image.saveAs'),
      defaultPath: `${base}.${ext}`,
      filters: [{ name: t('dialog.imageFilters'), extensions: [ext] }]
    });
    if (!destPath) return;
    const result = await api.assetsExportSave({ assetId: ref.assetId, destPath });
    toast(t('toast.assetSavedAs', { path: result.path }), 'success');
  } catch (error) {
    toast(t('toast.saveAsFailed', { message: errorMessage(error) }), 'error');
  }
}

/** 复制图片节点（生成带新 id 的副本）。 */
export function duplicateImageNode(nodeId: string): void {
  const store = useWorkspaceStore.getState();
  store.setSelection([nodeId], []);
  store.duplicateSelected();
}

/** 删除图片节点。 */
export function deleteImageNode(nodeId: string): void {
  const store = useWorkspaceStore.getState();
  store.setSelection([nodeId], []);
  store.deleteSelected();
}
