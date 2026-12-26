import { useCallback, useState } from 'react';
import type { ImageNode } from '@canvas/canvas-core';
import { resolveImageRef } from '@canvas/canvas-core';
import { ApiError, api, errorMessage } from '../../lib/ipc';
import { t } from '../../i18n';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

const GUIDE_CODES = new Set(['photocraft_not_installed', 'photocraft_invalid', 'photocraft_incompatible']);

export type PhotoCraftBusyKind = 'edit' | 'pull' | null;

/** 在 PhotoCraft 中编辑图片节点当前显示的版本（可脱离 React 组件调用，供快捷键复用）。 */
export async function editImageNodeInPhotoCraft(node: ImageNode): Promise<void> {
  const workspace = useWorkspaceStore.getState();
  const projectId = workspace.current?.id;
  const toast = useUiStore.getState().toast;
  if (!projectId) return;
  const ref = resolveImageRef(node);
  if (!ref) {
    toast(t('node.image.missingAsset'), 'warning');
    return;
  }
  try {
    await workspace.flush('flush');
    if (useWorkspaceStore.getState().saveState === 'error') {
      toast(errorMessage(useWorkspaceStore.getState().saveError), 'error');
      return;
    }
    const source =
      ref.kind === 'asset'
        ? ({ kind: 'asset', assetId: ref.assetId } as const)
        : ({ kind: 'folder', folderId: ref.folderId, relPath: ref.relPath } as const);
    const result = await api.photocraftBeginEdit({
      projectId,
      sourceNodeId: node.id,
      source,
      sourceLabel: node.data.displayName ?? undefined
    });
    useLibraryStore.getState().upsertSession(result.session);
    toast(result.message, 'success');
  } catch (error) {
    if (error instanceof ApiError && GUIDE_CODES.has(error.code)) {
      useUiStore.getState().openPhotoCraftGuide({ code: error.code, message: error.message });
    } else if (error instanceof ApiError && error.code === 'photocraft_launch_failed') {
      toast(error.message, 'error');
    } else {
      toast(errorMessage(error), 'error');
    }
  }
}

/** 手动取回最新版本：调用控制协议 app.save 导出当前内存中的修改。 */
export async function pullImageNodeLatest(node: ImageNode): Promise<void> {
  const workspace = useWorkspaceStore.getState();
  const projectId = workspace.current?.id;
  const toast = useUiStore.getState().toast;
  if (!projectId) return;
  const editSessionId = node.data.editSessionId ?? null;
  const sessions = useLibraryStore
    .getState()
    .sessions.filter((session) => session.projectId === projectId && (session.sourceNodeId === node.id || (editSessionId !== null && session.id === editSessionId)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const session = sessions[0];
  if (!session) {
    toast(t('photoCraft.pullNoSession'), 'info');
    return;
  }
  try {
    const result = await api.photocraftPullLatest({ sessionId: session.id });
    if (result.added) toast(t('photoCraft.pullDone'), 'success');
    else toast(t('photoCraft.pullUnchanged'), 'info');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

/** Hook 版本：为单个节点提供 busy 状态，避免重复点击。 */
export function usePhotoCraftActions() {
  const [busy, setBusy] = useState<Record<string, PhotoCraftBusyKind>>({});

  const edit = useCallback(async (node: ImageNode): Promise<void> => {
    if (busy[node.id]) return;
    setBusy((prev) => ({ ...prev, [node.id]: 'edit' }));
    try {
      await editImageNodeInPhotoCraft(node);
    } finally {
      setBusy((prev) => ({ ...prev, [node.id]: null }));
    }
  }, [busy]);

  const pull = useCallback(async (node: ImageNode): Promise<void> => {
    if (busy[node.id]) return;
    setBusy((prev) => ({ ...prev, [node.id]: 'pull' }));
    try {
      await pullImageNodeLatest(node);
    } finally {
      setBusy((prev) => ({ ...prev, [node.id]: null }));
    }
  }, [busy]);

  return { edit, pull, busy };
}

/**
 * 找到某个图片节点关联的 PhotoCraft 编辑会话（最近一次）：
 * - 来源节点：session.sourceNodeId === nodeId；
 * - PhotoCraft 修改子节点：session.id === node.data.editSessionId（便于直接在子节点上继续取回/再次编辑）。
 */
export function useSessionForNode(nodeId: string, editSessionId?: string | null): ReturnType<typeof useLibraryStore.getState>['sessions'][number] | undefined {
  const projectId = useWorkspaceStore((state) => state.current?.id);
  return useLibraryStore((state) => {
    let latest: (typeof state.sessions)[number] | undefined;
    for (const session of state.sessions) {
      if (session.projectId !== projectId) continue;
      const matches = session.sourceNodeId === nodeId || (Boolean(editSessionId) && session.id === editSessionId);
      if (!matches) continue;
      if (!latest || session.updatedAt > latest.updatedAt) latest = session;
    }
    return latest;
  });
}
