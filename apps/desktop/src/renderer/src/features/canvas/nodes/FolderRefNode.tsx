import { memo, useEffect, useMemo, useState } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { Check, ChevronLeft, ChevronRight, Eraser, FolderOpen, FolderX, ImageOff, RefreshCw, SquareCheck, Unlink } from 'lucide-react';
import { resolveGeneratorInputs, type FolderRefNode } from '@canvas/canvas-core';
import { api, errorMessage } from '../../../lib/ipc';
import { t } from '../../../i18n';
import { Badge, Spinner, cn } from '../../../components/primitives';
import { useFolderPage, useSelectedStatus } from '../../folders/useFolderEntries';
import { useLibraryStore } from '../../../stores/library';
import { useUiStore } from '../../../stores/ui';
import { useWorkspaceStore } from '../../../stores/workspace';
import type { CanvasRFNode } from './types';

const PAGE_SIZE = 24;

/** 文件夹参考图节点：绑定已注册的本地文件夹，勾选集合存入节点 selectedPaths。 */
export const FolderRefNodeView = memo(function FolderRefNodeView({ id, data, selected }: NodeProps<CanvasRFNode>) {
  const node = data.doc as FolderRefNode;
  const resizeNode = useWorkspaceStore((state) => state.resizeNode);
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const folders = useLibraryStore((state) => state.folders);
  const folder = folders.find((item) => item.id === node.data.folderId);
  const [page, setPage] = useState(1);
  const [rescanning, setRescanning] = useState(false);
  const effectiveFolderId = folder && folder.status !== 'unavailable' ? folder.id : null;
  const { data: pageData, loading, error } = useFolderPage(effectiveFolderId, page, PAGE_SIZE);
  const selectedStatus = useSelectedStatus(folder ? folder.id : null, node.data.selectedPaths);
  const selectedSet = useMemo(() => new Set(node.data.selectedPaths), [node.data.selectedPaths]);
  const totalPages = Math.max(1, Math.ceil((pageData?.total ?? folder?.entryCount ?? 0) / PAGE_SIZE));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const setSelectedPaths = (next: string[]) => updateNodeData(id, 'folder-ref', (current) => ({ ...current, selectedPaths: next }), '选择参考图');

  const toggle = (relPath: string) => {
    if (selectedSet.has(relPath)) setSelectedPaths(node.data.selectedPaths.filter((item) => item !== relPath));
    else setSelectedPaths([...node.data.selectedPaths, relPath]);
  };

  const selectAllPage = () => {
    const paths = (pageData?.items ?? []).filter((item) => item.status === 'ok').map((item) => item.relPath);
    const existing = new Set(node.data.selectedPaths);
    setSelectedPaths([...node.data.selectedPaths, ...paths.filter((path) => !existing.has(path))]);
  };

  const clearSelection = () => {
    if (node.data.selectedPaths.length > 0) setSelectedPaths([]);
  };

  const removeInvalid = () => {
    const invalid = new Set(selectedStatus.invalid.map((item) => item.relPath));
    setSelectedPaths(node.data.selectedPaths.filter((path) => !invalid.has(path)));
  };

  const rescan = async () => {
    if (!folder) return;
    setRescanning(true);
    try {
      await api.foldersRescan(folder.id);
      useLibraryStore.getState().handleFolderChanged({ folderId: folder.id, added: 0, updated: 0, removed: 0, reason: 'manual' });
    } catch (error) {
      useUiStore.getState().toast(errorMessage(error), 'error');
    } finally {
      setRescanning(false);
    }
  };

  const rebind = (folderId: string) => {
    if (!folderId) return;
    updateNodeData(id, 'folder-ref', () => ({ folderId, selectedPaths: [], recursive: false }), '更换文件夹');
    setPage(1);
  };

  const invalidCount = selectedStatus.invalid.length;
  const items = pageData?.items ?? [];
  const folderMissing = !folder;
  const unavailable = folder?.status === 'unavailable';

  const folderSelect = (
    <select
      className="input-base nodrag h-7 text-[12px]"
      value=""
      aria-label={t('node.folder.changeFolder')}
      onChange={(event) => rebind(event.target.value)}
    >
      <option value="">{t('node.folder.changeFolder')}…</option>
      {folders.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={260}
        minHeight={200}
        onResizeEnd={(_event, params) => resizeNode(id, params.width, params.height)}
      />
      <div className="node-card" data-node-type="folder-ref">
        <div className="node-header">
          <span className="node-type-dot" style={{ background: 'var(--node-folder)' }} />
          <FolderOpen className="h-3.5 w-3.5" style={{ color: 'var(--node-folder)' }} />
          <span className="truncate">{folder?.name ?? t('node.folder.type')}</span>
          {folder && (
            <Badge tone="neutral" className="ml-auto flex-none">
              {pageData?.total ?? folder.entryCount}
            </Badge>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2">
          {folderMissing && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line2 bg-panel2/50 p-3 text-center">
              <FolderX className="h-5 w-5 text-warn" />
              <div className="text-[12px] font-medium text-ink">{t('node.folder.needsAuth')}</div>
              <div className="text-[11px] leading-snug text-ink3">{t('node.folder.needsAuthHint')}</div>
              {folders.length > 0 ? (
                <div className="nodrag w-full">{folderSelect}</div>
              ) : (
                <button
                  type="button"
                  className="nodrag rounded-lg bg-panel2 px-2.5 py-1 text-[11.5px] text-ink2 hover:text-ink"
                  onClick={(event) => {
                    event.stopPropagation();
                    useUiStore.getState().openLeftPanel('folders');
                  }}
                >
                  {t('folders.addFolder')}
                </button>
              )}
            </div>
          )}

          {folder && unavailable && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line2 bg-warnsoft/40 p-3 text-center">
              <FolderX className="h-5 w-5 text-warn" />
              <div className="text-[12px] font-medium text-ink">{t('node.folder.unavailable')}</div>
              <div className="text-[11px] leading-snug text-ink3">{t('node.folder.unavailableHint')}</div>
              <div className="nodrag w-full">{folderSelect}</div>
            </div>
          )}

          {folder && !unavailable && (
            <>
              <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
                {loading && !pageData ? (
                  <div className="flex h-full items-center justify-center text-ink3">
                    <Spinner size={18} />
                  </div>
                ) : error ? (
                  <div className="rounded-lg bg-errsoft p-2 text-[11.5px] text-err">{error}</div>
                ) : items.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[11.5px] text-ink3">
                    <ImageOff className="h-4 w-4" />
                    {pageData && pageData.total === 0 ? t('node.folder.empty') : t('node.folder.loading')}
                  </div>
                ) : (
                  <div className="thumb-grid nodrag">
                    {items.map((item) => {
                      const isSelected = selectedSet.has(item.relPath);
                      const ok = item.status === 'ok' && item.thumbUrl;
                      return (
                        <button
                          key={item.relPath}
                          type="button"
                          title={item.status === 'ok' ? item.relPath : `${item.relPath} · ${item.reason ?? t('node.folder.empty')}`}
                          aria-label={item.relPath}
                          aria-pressed={isSelected}
                          className={cn('thumb-cell nodrag block cursor-pointer', isSelected && 'selected', !ok && 'invalid')}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggle(item.relPath);
                          }}
                        >
                          {ok ? (
                            <img src={item.thumbUrl as string} alt={item.name} loading="lazy" draggable={false} />
                          ) : (
                            <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 p-1 text-center text-[9px] leading-tight text-err">
                              <ImageOff className="h-3.5 w-3.5" />
                              {item.reason ?? t('folders.unsupportedItem')}
                            </span>
                          )}
                          <span className="thumb-check">{isSelected && <Check className="h-3 w-3" strokeWidth={3} />}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {invalidCount > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-errsoft px-2 py-1 text-[11px] text-err">
                  <span className="truncate">{t('node.folder.invalidTitle', { count: invalidCount })}</span>
                  <button type="button" className="nodrag flex-none font-medium underline underline-offset-2" onClick={(event) => { event.stopPropagation(); removeInvalid(); }}>
                    {t('node.folder.removeInvalid')}
                  </button>
                </div>
              )}

              <div className="flex flex-none items-center justify-between gap-2 text-[11px] text-ink3">
                <span>{t('node.folder.selectedCount', { count: node.data.selectedPaths.length })}</span>
                <div className="flex items-center gap-0.5">
                  <button type="button" className="node-icon-btn nodrag h-6 w-6 disabled:opacity-30" aria-label="上一页" disabled={page <= 1} onClick={(event) => { event.stopPropagation(); setPage((value) => Math.max(1, value - 1)); }}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[34px] text-center tabular-nums">{t('node.folder.page', { page, pages: totalPages })}</span>
                  <button type="button" className="node-icon-btn nodrag h-6 w-6 disabled:opacity-30" aria-label="下一页" disabled={page >= totalPages} onClick={(event) => { event.stopPropagation(); setPage((value) => Math.min(totalPages, value + 1)); }}>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex flex-none flex-wrap items-center gap-1 border-t border-line px-2 py-1.5">
          <button type="button" className="nodrag inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-ink2 hover:bg-panel2 hover:text-ink disabled:pointer-events-none disabled:opacity-40" disabled={!pageData || items.length === 0} onClick={(event) => { event.stopPropagation(); selectAllPage(); }}>
            <SquareCheck className="h-3.5 w-3.5" />
            {t('node.folder.selectAllPage')}
          </button>
          <button type="button" className="nodrag inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-ink2 hover:bg-panel2 hover:text-ink disabled:pointer-events-none disabled:opacity-40" disabled={node.data.selectedPaths.length === 0} onClick={(event) => { event.stopPropagation(); clearSelection(); }}>
            <Eraser className="h-3.5 w-3.5" />
            {t('node.folder.clear')}
          </button>
          {invalidCount > 0 && (
            <button type="button" className="nodrag inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-err hover:bg-errsoft" onClick={(event) => { event.stopPropagation(); removeInvalid(); }}>
              <Unlink className="h-3.5 w-3.5" />
              {t('node.folder.removeInvalid')}
            </button>
          )}
          <button type="button" className="nodrag ml-auto inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-ink3 hover:bg-panel2 hover:text-ink disabled:opacity-40" disabled={!folder || rescanning} title={t('node.folder.refresh')} onClick={(event) => { event.stopPropagation(); void rescan(); }}>
            <RefreshCw className={cn('h-3.5 w-3.5', rescanning && 'spin')} />
            {t('node.folder.refresh')}
          </button>
        </div>

        <Handle type="source" position={Position.Right} id="refs" style={{ borderColor: 'var(--node-folder)' }} />
      </div>
    </>
  );
});

// 保留引用以便未来在节点内预览时复用
void resolveGeneratorInputs;
