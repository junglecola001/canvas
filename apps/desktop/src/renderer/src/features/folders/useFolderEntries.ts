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
export function useFolderPage(folderId: string | null | undefined, page: number, pageSize: number, query = '', dir?: string): FolderPageState {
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
      .foldersEntries({ folderId, page, pageSize, query, ...(dir !== undefined ? { dir } : {}) })
      .then((data) => {
        if (!cancelled) setState({ loading: false, error: null, data });
      })
      .catch((error) => {
        if (!cancelled) setState({ loading: false, error: errorMessage(error), data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [folderId, page, pageSize, query, dir, revision]);
  return state;
}

const ALL_ENTRIES_PAGE_SIZE = 500;

/**
 * 一次性读取某个目录下的全部图片（自动拉取后续分页），用于不分页的参考图选择器。
 * 目录视图仍按资源管理器方式：只返回当前层直接图片，子文件夹作为目录项单独返回。
 */
export function useAllFolderEntries(folderId: string | null | undefined, query = '', dir?: string): FolderPageState {
  const revision = useLibraryStore((state) => (folderId ? (state.folderRevision[folderId] ?? 0) : 0));
  const [state, setState] = useState<FolderPageState>({ loading: Boolean(folderId), error: null, data: null });
  useEffect(() => {
    if (!folderId) {
      setState({ loading: false, error: null, data: null });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    void (async () => {
      try {
        const requestPage = (page: number) =>
          api.foldersEntries({
            folderId,
            page,
            pageSize: ALL_ENTRIES_PAGE_SIZE,
            query,
            ...(dir !== undefined ? { dir } : {})
          });
        const first = await requestPage(1);
        let items = first.items;
        const totalPages = Math.max(1, Math.ceil(first.total / ALL_ENTRIES_PAGE_SIZE));
        if (totalPages > 1) {
          const rest = await Promise.all(Array.from({ length: totalPages - 1 }, (_, index) => requestPage(index + 2)));
          for (const page of rest) items = items.concat(page.items);
        }
        if (!cancelled) setState({ loading: false, error: null, data: { ...first, items, page: 1 } });
      } catch (error) {
        if (!cancelled) setState({ loading: false, error: errorMessage(error), data: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [folderId, query, dir, revision]);
  return state;
}

/** 把旧的扁平条目按所在子文件夹分组，用于根目录“按子文件夹分类”视图。 */
export function groupEntriesByDirectory<T extends { relPath: string }>(entries: T[]): Array<{ dir: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const slash = entry.relPath.lastIndexOf('/');
    const dir = slash > 0 ? entry.relPath.slice(0, slash) : '';
    const list = groups.get(dir);
    if (list) list.push(entry);
    else groups.set(dir, [entry]);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
    .map(([dir, items]) => ({ dir, items }));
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
