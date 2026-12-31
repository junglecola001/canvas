import { create } from 'zustand';
import { PANEL_WIDTH_LIMITS, type ThemeMode } from '../../../shared/api';

export type ToastTone = 'info' | 'success' | 'error' | 'warning';
export type LeftTab = 'prompts' | 'folders';
export type SettingsTab = 'providers' | 'photocraft' | 'general' | 'about';
export type ResolvedTheme = 'light' | 'dark';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

export type ConfirmOptions = {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'default';
  /** 可选的额外复选框（如“同时删除专属素材”） */
  checkboxLabel?: string;
};

interface ConfirmState extends ConfirmOptions {
  resolve: (result: { confirmed: boolean; checked: boolean }) => void;
}

interface UiState {
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  leftPanelOpen: boolean;
  leftPanelWidth: number;
  leftTab: LeftTab;
  inspectorOpen: boolean;
  chatOpen: boolean;
  inspectorWidth: number;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  photoCraftGuide: { code: string; message: string } | null;
  lightbox: { url: string; title?: string } | null;
  toasts: ToastItem[];
  confirmState: ConfirmState | null;
  setThemeMode: (mode: ThemeMode) => void;
  setResolvedTheme: (theme: ResolvedTheme) => void;
  openLeftPanel: (tab?: LeftTab) => void;
  closeLeftPanel: () => void;
  toggleLeftPanel: (tab: LeftTab) => void;
  setLeftTab: (tab: LeftTab) => void;
  setLeftPanelWidth: (width: number) => void;
  setInspectorWidth: (width: number) => void;
  hydrateLayout: (layout: { leftPanelWidth?: number; inspectorWidth?: number }) => void;
  toggleInspector: () => void;
  toggleChat: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTab) => void;
  toast: (message: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
  confirm: (options: ConfirmOptions) => Promise<{ confirmed: boolean; checked: boolean }>;
  resolveConfirm: (confirmed: boolean, checked?: boolean) => void;
  openPhotoCraftGuide: (info: { code: string; message: string }) => void;
  closePhotoCraftGuide: () => void;
  openLightbox: (lightbox: { url: string; title?: string }) => void;
  closeLightbox: () => void;
}

let toastCounter = 0;

export const useUiStore = create<UiState>((set, get) => ({
  themeMode: 'system',
  resolvedTheme: 'light',
  leftPanelOpen: true,
  leftPanelWidth: PANEL_WIDTH_LIMITS.left.default,
  leftTab: 'prompts',
  inspectorOpen: true,
  chatOpen: false,
  inspectorWidth: PANEL_WIDTH_LIMITS.inspector.default,
  settingsOpen: false,
  settingsTab: 'providers',
  photoCraftGuide: null,
  lightbox: null,
  toasts: [],
  confirmState: null,

  setThemeMode: (themeMode) => set({ themeMode }),
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),

  openLeftPanel: (tab) => set((state) => ({ leftPanelOpen: true, leftTab: tab ?? state.leftTab })),
  closeLeftPanel: () => set({ leftPanelOpen: false }),
  toggleLeftPanel: (tab) => set((state) => (state.leftPanelOpen && state.leftTab === tab ? { leftPanelOpen: false } : { leftPanelOpen: true, leftTab: tab })),
  setLeftTab: (leftTab) => set({ leftTab, leftPanelOpen: true }),
  setLeftPanelWidth: (width) =>
    set({ leftPanelWidth: Math.min(PANEL_WIDTH_LIMITS.left.max, Math.max(PANEL_WIDTH_LIMITS.left.min, Math.round(width))) }),
  setInspectorWidth: (width) =>
    set({ inspectorWidth: Math.min(PANEL_WIDTH_LIMITS.inspector.max, Math.max(PANEL_WIDTH_LIMITS.inspector.min, Math.round(width))) }),
  hydrateLayout: (layout) =>
    set((state) => ({
      leftPanelWidth:
        typeof layout.leftPanelWidth === 'number'
          ? Math.min(PANEL_WIDTH_LIMITS.left.max, Math.max(PANEL_WIDTH_LIMITS.left.min, Math.round(layout.leftPanelWidth)))
          : state.leftPanelWidth,
      inspectorWidth:
        typeof layout.inspectorWidth === 'number'
          ? Math.min(PANEL_WIDTH_LIMITS.inspector.max, Math.max(PANEL_WIDTH_LIMITS.inspector.min, Math.round(layout.inspectorWidth)))
          : state.inspectorWidth
    })),
  toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
  toggleChat: () => set((state) => ({ chatOpen: !state.chatOpen })),

  openSettings: (tab) => set((state) => ({ settingsOpen: true, settingsTab: tab ?? state.settingsTab })),
  closeSettings: () => set({ settingsOpen: false }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),

  toast: (message, tone = 'info') => {
    const id = ++toastCounter;
    set((state) => ({ toasts: [...state.toasts.slice(-4), { id, tone, message }] }));
    setTimeout(() => {
      if (get().toasts.some((item) => item.id === id)) {
        set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }));
      }
    }, 4500);
  },
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })),

  confirm: (options) =>
    new Promise((resolve) => {
      set({ confirmState: { ...options, resolve } });
    }),
  resolveConfirm: (confirmed, checked = false) => {
    const pending = get().confirmState;
    set({ confirmState: null });
    pending?.resolve({ confirmed, checked });
  },

  openPhotoCraftGuide: (info) => set({ photoCraftGuide: info }),
  closePhotoCraftGuide: () => set({ photoCraftGuide: null }),
  openLightbox: (lightbox) => set({ lightbox }),
  closeLightbox: () => set({ lightbox: null })
}));
