import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronLeft, ChevronRight, FolderOpen, FolderPlus, FolderX, ImageOff, Plus, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react';
import type { FolderEntry } from '../../../../shared/api';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { formatBytes } from '../../lib/format';
import { Badge, Button, IconButton, Spinner, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { groupEntriesByDirectory, useFolderPage } from './useFolderEntries';

const PANEL_PAGE_SIZE = 48;

export function FolderPanel() {
  const folders = useLibraryStore((state) => state.folders);
  const scanProgress = useLibraryStore((state) => state.scanProgress);
  const toast = useUiStore((state) => state.toast);
  const confirm = useUiStore((state) => state.confirm);

  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [currentDir, setCurrentDir] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectedFolderId && folders.some((folder) => folder.id === selectedFolderId)) return;
    setSelectedFolderId(folders[0]?.id ?? null);
  }, [folders, selectedFolderId]);

  const selectedFolder = folders.find((folder) => folder.id === selectedFolderId) ?? null;
  const effectiveId = selectedFolder ? selectedFolder.id : null;
  const active = effectiveId !== null && selectedFolder?.status !== 'unavailable';
  // 根目录先按旧的扁平结果读取并分组（类似资源管理器按子文件夹分类）；进入子文件夹后只读当前层。
  const browseDir = currentDir === '' ? undefined : currentDir;
  const { data: pageData, loading, error } = useFolderPage(active ? effectiveId : null, page, PANEL_PAGE_SIZE, query, browseDir);
  const items = pageData?.items ?? [];
  const directories = pageData?.directories ?? [];
  const totalPages = Math.max(1, Math.ceil((pageData?.total ?? 0) / PANEL_PAGE_SIZE));
  const progress = effectiveId ? scanProgress[effectiveId] : undefined;
  const scanning = selectedFolder?.status === 'scanning' || progress?.done === false;
  const searching = query.trim().length > 0;
  const groupedRoot = currentDir === '' && !searching;
  const groups = useMemo(() => groupEntriesByDirectory(items), [items]);

  useEffect(() => {
    setPage(1);
    setCurrentDir('');
  }, [selectedFolderId]);

  useEffect(() => {
    setPage(1);
  }, [query, currentDir]);

  const enterDir = (dir: string) => {
    setCurrentDir(dir);
    setPage(1);
  };

  const refreshFolder = (folderId: string) => {
    useLibraryStore.getState().handleFolderChanged({ folderId, added: 0, updated: 0, removed: 0, reason: 'manual' });
  };

  const addFolder = async () => {
    setAdding(true);
    try {
      const dir = await api.chooseDirectory(t('folders.addFolder'));
      if (!dir) return;
      // 默认包含子文件夹，按子文件夹分类浏览（仍可在面板中关闭）
      const folder = await api.foldersAdd({ path: dir, recursive: true });
      await useLibraryStore.getState().loadFolders();
      setSelectedFolderId(folder.id);
      setQuery('');
      setPage(1);
      setCurrentDir('');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setAdding(false);
    }
  };

  const removeFolder = async (folder: { id: string; name: string }) => {
    const result = await confirm({
      title: t('folders.removeConfirmTitle'),
      message: t('folders.removeConfirmMessage', { name: folder.name }),
      tone: 'danger',
      confirmLabel: t('common.remove')
    });
    if (!result.confirmed) return;
    try {
      await api.foldersRemove(folder.id);
      await useLibraryStore.getState().loadFolders();
      toast(t('folders.removed'), 'info');
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const rescan = async () => {
    if (!selectedFolder) return;
    setRescanning(true);
    try {
      await api.foldersRescan(selectedFolder.id);
      refreshFolder(selectedFolder.id);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setRescanning(false);
    }
  };

  const toggleRecursive = async () => {
    if (!selectedFolder) return;
    try {
      await api.foldersUpdate({ folderId: selectedFolder.id, recursive: !selectedFolder.recursive });
      await useLibraryStore.getState().loadFolders();
      refreshFolder(selectedFolder.id);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const addToCanvas = () => {
    if (!selectedFolder) return;
    useWorkspaceStore.getState().addFolderRefNode(selectedFolder.id);
  };

  const addSingle = (entry: FolderEntry) => {
    if (!selectedFolder) return;
    useWorkspaceStore.getState().addImageNodeFromFolderEntry(selectedFolder.id, entry);
  };

  const folderLabel = useMemo(() => {
    if (!selectedFolder) return t('folders.selectHint');
    return selectedFolder.name;
  }, [selectedFolder]);

  const breadcrumbSegments = useMemo(() => {
    const parts = currentDir.split('/').filter(Boolean);
    return parts.map((name, index) => ({
      name,
      relPath: parts.slice(0, index + 1).join('/')
    }));
  }, [currentDir]);

  const renderEntry = (entry: FolderEntry) => (
    <div key={entry.relPath} className="group relative">
      <button
        type="button"
        className="focus-ring block aspect-square w-full overflow-hidden rounded-lg border border-line bg-panel2"
        title={`${entry.relPath}\n${entry.width ?? '?'}×${entry.height ?? '?'} · ${formatBytes(entry.size)}`}
        onDoubleClick={() => addSingle(entry)}
      >
        {entry.status === 'ok' && entry.thumbUrl ? (
          <img src={entry.thumbUrl} alt={entry.name} loading="lazy" draggable={false} className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-center text-[10px] leading-tight text-ink3">
            <ImageOff className="h-4 w-4" />
            {entry.status === 'too_large' ? t('folders.tooLarge') : entry.reason ?? t('folders.unsupportedItem')}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={t('folders.addToCanvas')}
        title={t('folders.addToCanvas')}
        disabled={entry.status !== 'ok'}
        className="absolute top-1 right-1 hidden h-6 w-6 items-center justify-center rounded-md bg-panel/90 text-ink shadow-sm group-hover:flex hover:bg-panel disabled:hidden"
        onClick={() => addSingle(entry)}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      <div className="mt-1 truncate text-[10.5px] text-ink2" title={entry.relPath}>
        {entry.name}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none flex-col gap-2 border-b border-line p-3">
        <div className="flex items-center gap-1.5">
          <select
            className="input-base h-8 min-w-0 flex-1"
            aria-label={t('folders.title')}
            value={selectedFolderId ?? ''}
            disabled={folders.length === 0}
            onChange={(event) => setSelectedFolderId(event.target.value || null)}
          >
            {folders.length === 0 && <option value="">{t('folders.selectHint')}</option>}
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
                {folder.status === 'unavailable' ? ` · ${t('folders.unavailable')}` : ''}
              </option>
            ))}
          </select>
          <Button variant="primary" size="sm" className="h-8 flex-none" icon={adding ? undefined : <FolderPlus className="h-3.5 w-3.5" />} loading={adding} onClick={() => void addFolder()}>
            {t('folders.addFolder')}
          </Button>
        </div>
      </div>

      {folders.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-panel2 text-ink3">
            <FolderOpen className="h-5 w-5" />
          </span>
          <div className="text-[13px] font-semibold text-ink">{t('folders.empty')}</div>
          <div className="max-w-[250px] text-[12px] leading-relaxed text-ink3">{t('folders.emptyHint')}</div>
          <Button variant="primary" icon={<FolderPlus className="h-3.5 w-3.5" />} loading={adding} onClick={() => void addFolder()}>
            {t('folders.addFolder')}
          </Button>
        </div>
      ) : !selectedFolder ? null : (
        <>
          <div className="flex flex-none flex-col gap-2 border-b border-line px-3 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[12.5px] font-semibold text-ink" title={selectedFolder.path}>
                    {folderLabel}
                  </span>
                  {selectedFolder.status === 'unavailable' ? (
                    <Badge tone="err">{t('folders.unavailable')}</Badge>
                  ) : scanning ? (
                    <Badge tone="warn">
                      <Spinner size={10} />
                      {t('folders.scanning')}
                      {progress && !progress.done ? ` ${progress.scanned}` : ''}
                    </Badge>
                  ) : (
                    <Badge tone="ok">{t('folders.count', { count: selectedFolder.entryCount })}</Badge>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[10.5px] text-ink3" title={selectedFolder.path}>
                  {selectedFolder.path}
                </div>
              </div>
              <div className="flex flex-none items-center gap-0.5">
                <IconButton label={t('folders.rescan')} disabled={rescanning || !active} onClick={() => void rescan()}>
                  <RefreshCw className={cn('h-3.5 w-3.5', rescanning && 'spin')} />
                </IconButton>
                <IconButton label={t('folders.removeFolder')} tone="danger" onClick={() => void removeFolder(selectedFolder)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            </div>

            {active && (
              <div className="flex flex-wrap items-center gap-1 text-[11px] text-ink3" aria-label={t('folders.root')}>
                {currentDir !== '' && (
                  <button
                    type="button"
                    className="focus-ring inline-flex h-6 w-6 items-center justify-center rounded-md text-ink2 hover:bg-panel2 hover:text-ink"
                    aria-label={t('folders.up')}
                    title={t('folders.up')}
                    onClick={() => {
                      const parts = currentDir.split('/').filter(Boolean);
                      enterDir(parts.slice(0, -1).join('/'));
                    }}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('folders.root')}
                  title={`${t('folders.root')}：${selectedFolder.name}`}
                  className={cn(
                    'focus-ring max-w-[140px] truncate rounded-md px-1.5 py-0.5 hover:bg-panel2 hover:text-ink',
                    currentDir === '' && 'font-medium text-ink2'
                  )}
                  onClick={() => enterDir('')}
                >
                  {selectedFolder.name}
                </button>
                {breadcrumbSegments.map((segment) => (
                  <span key={segment.relPath} className="flex min-w-0 items-center gap-1">
                    <ChevronRight className="h-3 w-3 flex-none text-ink3" />
                    <button
                      type="button"
                      className={cn(
                        'focus-ring max-w-[110px] truncate rounded-md px-1.5 py-0.5 hover:bg-panel2 hover:text-ink',
                        segment.relPath === currentDir && 'font-medium text-ink2'
                      )}
                      onClick={() => enterDir(segment.relPath)}
                    >
                      {segment.name}
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink3" />
              <input
                ref={searchRef}
                className="input-base h-8 pl-8"
                placeholder={t('folders.searchPlaceholder')}
                aria-label={t('folders.searchPlaceholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <Button variant="primary" size="sm" icon={<Plus className="h-3 w-3" />} disabled={!active} onClick={addToCanvas}>
                {t('folders.addToCanvas')}
              </Button>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-ink2">
                <input type="checkbox" checked={selectedFolder.recursive} disabled={!active} onChange={() => void toggleRecursive()} />
                {t('folders.recursive')}
              </label>
            </div>
            <div className="flex items-start gap-1.5 text-[10.5px] leading-snug text-ink3">
              <ShieldCheck className="mt-0.5 h-3 w-3 flex-none" />
              {t('folders.emptyHint')}
            </div>
          </div>

          <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-3">
            {selectedFolder.status === 'unavailable' ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line2 bg-warnsoft/40 p-5 text-center">
                <FolderX className="h-6 w-6 text-warn" />
                <div className="text-[13px] font-medium text-ink">{t('folders.unavailable')}</div>
                <div className="max-w-[250px] text-[11.5px] leading-snug text-ink3">{t('node.folder.unavailableHint')}</div>
              </div>
            ) : loading && !pageData ? (
              <div className="flex justify-center py-10">
                <Spinner size={20} />
              </div>
            ) : error ? (
              <div className="rounded-xl bg-errsoft p-3 text-[12px] text-err">{error}</div>
            ) : items.length === 0 && directories.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line2 bg-panel2/40 p-6 text-center text-[12px] text-ink3">
                <ImageOff className="h-5 w-5" />
                {t('folders.emptyFolder')}
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3" data-testid="folder-grid">
                  {!groupedRoot && directories.length > 0 && (
                    <div className="grid grid-cols-3 gap-2" data-testid="folder-dirs">
                      {directories.map((dir) => (
                        <button
                          key={dir.relPath}
                          type="button"
                          aria-label={dir.name}
                          title={t('folders.enterFolder', { name: dir.relPath })}
                          className="focus-ring flex min-w-0 flex-col items-center gap-1 rounded-lg border border-line bg-panel2/60 px-1.5 py-2 text-center hover:border-accent hover:bg-accentsoft/40"
                          onClick={() => enterDir(dir.relPath)}
                        >
                          <FolderOpen className="h-6 w-6 text-[color:var(--node-folder)]" />
                          <span className="w-full truncate text-[11px] font-medium text-ink">{dir.name}</span>
                          <span className="text-[10px] text-ink3">{t('folders.imagesCount', { count: dir.imageCount })}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {groupedRoot ? (
                    groups.length === 0 ? null : (
                      groups.map((group) => (
                        <div key={group.dir || '__root__'} className="flex flex-col gap-1.5">
                          <button
                            type="button"
                            aria-label={group.dir ? (group.dir.split('/').pop() ?? group.dir) : selectedFolder.name}
                            title={group.dir ? t('folders.enterFolder', { name: group.dir }) : selectedFolder.name}
                            className="focus-ring flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[11.5px] font-medium text-ink2 hover:bg-panel2 hover:text-ink"
                            onClick={() => enterDir(group.dir)}
                          >
                            <FolderOpen className="h-3.5 w-3.5 flex-none text-[color:var(--node-folder)]" />
                            <span className="truncate">{group.dir || t('folders.root')}</span>
                            <span className="flex-none text-[10.5px] font-normal text-ink3">{group.items.length}</span>
                          </button>
                          <div className="grid grid-cols-3 gap-2">{group.items.map(renderEntry)}</div>
                        </div>
                      ))
                    )
                  ) : (
                    <div className="grid grid-cols-3 gap-2">{items.map(renderEntry)}</div>
                  )}
                </div>
                <div className="mt-2 text-center text-[10.5px] text-ink3">{t('folders.doubleClickHint')}</div>
              </>
            )}
          </div>

          {active && pageData && pageData.total > PANEL_PAGE_SIZE && (
            <div className="flex flex-none items-center justify-between gap-2 border-t border-line px-3 py-2 text-[11.5px] text-ink3">
              <span>{t('folders.count', { count: pageData.total })}</span>
              <div className="flex items-center gap-1">
                <IconButton label="上一页" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
                  <ChevronLeft className="h-3.5 w-3.5" />
                </IconButton>
                <span className="min-w-[44px] text-center tabular-nums">
                  {page}/{totalPages}
                </span>
                <IconButton label="下一页" disabled={page >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>
                  <ChevronRight className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
