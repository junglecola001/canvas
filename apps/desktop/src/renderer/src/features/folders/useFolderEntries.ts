import { useEffect, useMemo, useRef, useState } from 'react';
import type { FolderEntry, FolderPage } from '../../../../shared/api';
import { api, errorMessage } from '../../lib/ipc';
import { useLibraryStore } from '../../stores/library';

export interface FolderPageState {
  loading: boolean;
  error: string | null;
  data: FolderPage | null;
}

/** 分页读取文件夹条目；同一文件夹的监听事件会通过 folderRevision 触发自动重新拉取。 */
export function useFolderPage(folderId: string | null | undefined, page: number, pageSize: number, query = ''): FolderPageState {
  const revision = useLibraryStore((state) => (folderId ? (state.folderRevision[folderId] ?? 0) : 0));
  const [state, setState] = useState<FolderPageState>({ loading: Boolean(folderId), error: null, data: null });
  useEffect(() => {
    if (!folderId) {
      setState({ loading: false, error: null, data: null });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    api
      .foldersEntries({ folderId, page, pageSize, query })
      .then((data) => {
        if (!cancelled) setState({ loading: false, error: null, data });
      })
      .catch((error) => {
        if (!cancelled) setState({ loading: false, error: errorMessage(error), data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [folderId, page, pageSize, query, revision]);
  return state;
}

export interface SelectedStatusState {
  loading: boolean;
  invalid: Array<{ relPath: string; status: string; reason: string | null }>;
  folderStatus: string | null;
}

/** 校验已选路径是否仍然有效（用于失效项标红与“移除失效项”）。 */
export function useSelectedStatus(folderId: string | null | undefined, selectedPaths: string[]): SelectedStatusState {
  const revision = useLibraryStore((state) => (folderId ? (state.folderRevision[folderId] ?? 0) : 0));
  const key = selectedPaths.join('\n');
  const [state, setState] = useState<SelectedStatusState>({ loading: false, invalid: [], folderStatus: null });
  useEffect(() => {
    if (!folderId || selectedPaths.length === 0) {
      setState({ loading: false, invalid: [], folderStatus: null });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    api
      .foldersCheckSelected({ folderId, relPaths: selectedPaths })
      .then((result) => {
        if (cancelled) return;
        setState({
          loading: false,
          folderStatus: result.folderStatus,
          invalid: result.items.filter((item) => item.status !== 'ok')
        });
      })
      .catch(() => {
        if (!cancelled) setState({ loading: false, invalid: [], folderStatus: null });
      });
    return () => {
      cancelled = true;
    };
  }, [folderId, key, revision]);
  return state;
}

export type FolderEntryState = (FolderEntry & { folderStatus: string }) | null | undefined;

/** 单个本地文件夹图片节点的 URL 解析（undefined 表示加载中，null 表示不可用）。 */
export function useFolderEntry(folderId: string | null | undefined, relPath: string | null | undefined): FolderEntryState {
  const revision = useLibraryStore((state) => (folderId ? (state.folderRevision[folderId] ?? 0) : 0));
  const [entry, setEntry] = useState<FolderEntryState>(undefined);
  useEffect(() => {
    if (!folderId || !relPath) {
      setEntry(null);
      return;
    }
    let cancelled = false;
    setEntry(undefined);
    api
      .foldersEntry({ folderId, relPath })
      .then((result) => {
        if (!cancelled) setEntry(result);
      })
      .catch(() => {
        if (!cancelled) setEntry(null);
      });
    return () => {
      cancelled = true;
    };
  }, [folderId, relPath, revision]);
  return entry;
}

/** 记录上一次值的 ref，用于输入框失焦时提交历史快照。 */
export function useLatestRef<T>(value: T): { current: T } {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

/** 过滤出符合搜索词的条目（用于面板内的客户端即时过滤占位，真正查询由后端完成）。 */
export function filterEntries(entries: FolderEntry[], query: string): FolderEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) => entry.name.toLowerCase().includes(q) || entry.relPath.toLowerCase().includes(q));
}

export function useMemoizedEntries(entries: FolderEntry[] | undefined, query: string): FolderEntry[] {
  return useMemo(() => filterEntries(entries ?? [], query), [entries, query]);
}
