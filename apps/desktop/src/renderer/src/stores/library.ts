import { create } from 'zustand';
import type {
  AppInfo,
  Config,
  FolderChangeEvent,
  FolderScanEvent,
  FolderSource,
  PhotoCraftSession,
  PhotoCraftStatus,
  PhotoCraftVersionEvent,
  PromptLibrary,
  ProviderRecord
} from '../../../shared/api';
import { api, errorMessage } from '../lib/ipc';

export interface AssetCacheEntry {
  url: string;
  thumbUrl: string;
  missing: boolean;
  width?: number | null;
  height?: number | null;
  mime?: string;
  bytes?: number;
  originalName?: string | null;
}

interface LibraryState {
  initialized: boolean;
  info: AppInfo | null;
  config: Config | null;
  providers: ProviderRecord[];
  promptLibrary: PromptLibrary;
  favorites: string[];
  folders: FolderSource[];
  folderRevision: Record<string, number>;
  scanProgress: Record<string, { scanned: number; done: boolean }>;
  assetCache: Record<string, AssetCacheEntry>;
  sessions: PhotoCraftSession[];
  photoCraftStatus: PhotoCraftStatus | null;

  bootstrap: () => Promise<void>;
  setInfo: (info: AppInfo) => void;
  setConfig: (config: Config) => void;
  updateConfig: (patch: Partial<Config>) => Promise<Config | null>;
  loadProviders: () => Promise<void>;
  setProviders: (providers: ProviderRecord[]) => void;
  loadPrompts: () => Promise<void>;
  setFavorites: (keys: string[]) => void;
  loadFolders: () => Promise<void>;
  setFolders: (folders: FolderSource[]) => void;
  handleFolderChanged: (event: FolderChangeEvent) => void;
  handleScanProgress: (event: FolderScanEvent) => void;
  loadSessions: (projectId?: string) => Promise<PhotoCraftSession[]>;
  upsertSession: (session: PhotoCraftSession) => void;
  loadPhotoCraftStatus: (force?: boolean) => Promise<PhotoCraftStatus | null>;
  setPhotoCraftStatus: (status: PhotoCraftStatus) => void;
  putAsset: (asset: {
    id: string;
    url: string;
    thumbUrl: string;
    width?: number | null;
    height?: number | null;
    mime?: string;
    bytes?: number;
    originalName?: string | null;
  }) => void;
  markAssetMissing: (assetId: string) => void;
  ensureAsset: (assetId: string) => Promise<AssetCacheEntry | null>;
  putAssetFromVersionEvent: (event: PhotoCraftVersionEvent) => void;
}

const EMPTY_PROMPTS: PromptLibrary = { packs: [], custom: [], favoriteKeys: [] };
const inFlight = new Map<string, Promise<AssetCacheEntry | null>>();

export const useLibraryStore = create<LibraryState>((set, get) => ({
  initialized: false,
  info: null,
  config: null,
  providers: [],
  promptLibrary: EMPTY_PROMPTS,
  favorites: [],
  folders: [],
  folderRevision: {},
  scanProgress: {},
  assetCache: {},
  sessions: [],
  photoCraftStatus: null,

  bootstrap: async () => {
    const [info, config, providers, promptLibrary, folders, photoCraftStatus] = await Promise.all([
      api.appInfo(),
      api.configGet(),
      api.providersList(),
      api.promptsList(),
      api.foldersList(),
      api.photocraftStatus().catch(() => null)
    ]);
    set({
      initialized: true,
      info,
      config,
      providers,
      promptLibrary,
      favorites: promptLibrary.favoriteKeys,
      folders,
      photoCraftStatus
    });
  },

  setInfo: (info) => set({ info }),
  setConfig: (config) => set({ config }),

  updateConfig: async (patch) => {
    try {
      const config = await api.configUpdate(patch);
      set({ config });
      return config;
    } catch (error) {
      useUiError(error);
      return null;
    }
  },

  loadProviders: async () => {
    try {
      set({ providers: await api.providersList() });
    } catch (error) {
      useUiError(error);
    }
  },
  setProviders: (providers) => set({ providers }),

  loadPrompts: async () => {
    try {
      const promptLibrary = await api.promptsList();
      set({ promptLibrary, favorites: promptLibrary.favoriteKeys });
    } catch (error) {
      useUiError(error);
    }
  },
  setFavorites: (favorites) => set({ favorites }),

  loadFolders: async () => {
    try {
      set({ folders: await api.foldersList() });
    } catch (error) {
      useUiError(error);
    }
  },
  setFolders: (folders) => set({ folders }),

  handleFolderChanged: (event) => {
    set((state) => ({
      folderRevision: { ...state.folderRevision, [event.folderId]: (state.folderRevision[event.folderId] ?? 0) + 1 }
    }));
    void get().loadFolders();
  },
  handleScanProgress: (event) => {
    set((state) => ({ scanProgress: { ...state.scanProgress, [event.folderId]: { scanned: event.scanned, done: event.done } } }));
    if (event.done) void get().loadFolders();
  },

  loadSessions: async (projectId) => {
    try {
      const sessions = await api.photocraftListSessions(projectId);
      set((state) => {
        if (!projectId) return { sessions };
        const others = state.sessions.filter((session) => session.projectId !== projectId);
        return { sessions: [...others, ...sessions] };
      });
      return sessions;
    } catch {
      return [];
    }
  },
  upsertSession: (session) =>
    set((state) => {
      const exists = state.sessions.some((item) => item.id === session.id);
      return { sessions: exists ? state.sessions.map((item) => (item.id === session.id ? session : item)) : [session, ...state.sessions] };
    }),

  loadPhotoCraftStatus: async (force = false) => {
    try {
      const status = await api.photocraftStatus(force);
      set({ photoCraftStatus: status });
      return status;
    } catch (error) {
      useUiError(error);
      return null;
    }
  },
  setPhotoCraftStatus: (photoCraftStatus) => set({ photoCraftStatus }),

  putAsset: (asset) =>
    set((state) => ({
      assetCache: {
        ...state.assetCache,
        [asset.id]: {
          url: asset.url,
          thumbUrl: asset.thumbUrl,
          missing: false,
          width: asset.width,
          height: asset.height,
          mime: asset.mime,
          bytes: asset.bytes,
          originalName: asset.originalName
        }
      }
    })),

  markAssetMissing: (assetId) =>
    set((state) => ({ assetCache: { ...state.assetCache, [assetId]: { url: '', thumbUrl: '', missing: true } } })),

  ensureAsset: async (assetId) => {
    const cached = get().assetCache[assetId];
    if (cached) return cached;
    const existing = inFlight.get(assetId);
    if (existing) return existing;
    const request = api
      .assetsGet(assetId)
      .then((asset) => {
        const entry: AssetCacheEntry = {
          url: asset.url,
          thumbUrl: asset.thumbUrl,
          missing: false,
          width: asset.width,
          height: asset.height,
          mime: asset.mime,
          bytes: asset.bytes,
          originalName: asset.originalName
        };
        set((state) => ({ assetCache: { ...state.assetCache, [assetId]: entry } }));
        return entry;
      })
      .catch(() => {
        const entry: AssetCacheEntry = { url: '', thumbUrl: '', missing: true };
        set((state) => ({ assetCache: { ...state.assetCache, [assetId]: entry } }));
        return entry;
      })
      .finally(() => {
        inFlight.delete(assetId);
      });
    inFlight.set(assetId, request);
    return request;
  },

  putAssetFromVersionEvent: (event) => {
    get().putAsset({
      id: event.version.assetId,
      url: event.url,
      thumbUrl: event.thumbUrl,
      width: event.width,
      height: event.height,
      mime: 'image/png',
      bytes: 0,
      originalName: null
    });
  }
}));

// 延迟导入以避免 store 之间的循环依赖在初始化时报错
function useUiError(error: unknown): void {
  void import('./ui').then(({ useUiStore }) => {
    useUiStore.getState().toast(errorMessage(error), 'error');
  });
}
