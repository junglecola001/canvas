import { useEffect } from 'react';
import { Layers } from 'lucide-react';
import { EV, type FolderChangeEvent, type FolderScanEvent, type GenerationJob, type PhotoCraftStatus, type PhotoCraftVersionEvent } from '../../shared/api';
import { t } from './i18n';
import { api, onEvent } from './lib/ipc';
import { ConfirmHost, Lightbox, Toasts } from './components/Overlays';
import { CanvasView } from './features/canvas/CanvasView';
import { Inspector } from './features/canvas/Inspector';
import { TopBar } from './features/canvas/TopBar';
import { ChatPage } from './features/chat/ChatPanel';
import { useCanvasShortcuts } from './features/canvas/useCanvasShortcuts';
import { LeftPanel } from './features/layout/LeftPanel';
import { PhotoCraftGuide } from './features/photocraft/PhotoCraftGuide';
import { ProjectHub } from './features/projects/ProjectHub';
import { SettingsDialog } from './features/settings/SettingsDialog';
import { useGenerationStore } from './stores/generation';
import { useLibraryStore } from './stores/library';
import { useUiStore } from './stores/ui';
import { useWorkspaceStore } from './stores/workspace';

/** 主题：把 themeMode 解析成实际主题并写入 <html data-theme>，system 时跟随系统变化。 */
function useThemeEffect(): void {
  const themeMode = useUiStore((state) => state.themeMode);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = themeMode === 'system' ? (media.matches ? 'dark' : 'light') : themeMode;
      useUiStore.getState().setResolvedTheme(resolved);
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    if (themeMode === 'system') media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [themeMode]);
}

/** 订阅主进程事件：生成任务状态、文件夹变化、PhotoCraft 版本与关闭前强制落盘。 */
function useBackendEvents(): void {
  useEffect(() => {
    const offs: Array<() => void> = [];

    offs.push(
      onEvent<GenerationJob>(EV.generationUpdate, (job) => {
        const generation = useGenerationStore.getState();
        generation.upsert(job);
        if (job.status === 'succeeded') {
          useWorkspaceStore.getState().applyGenerationResult(job);
        } else if (job.status === 'failed') {
          const currentId = useWorkspaceStore.getState().current?.id;
          if (currentId === job.projectId) {
            useUiStore.getState().toast(t('generation.failedToast', { message: job.error?.message ?? '' }), 'error');
          }
        }
      })
    );

    offs.push(
      onEvent<FolderChangeEvent>(EV.foldersChanged, (event) => {
        useLibraryStore.getState().handleFolderChanged(event);
      })
    );

    offs.push(
      onEvent<FolderScanEvent>(EV.foldersScan, (event) => {
        useLibraryStore.getState().handleScanProgress(event);
      })
    );

    offs.push(
      onEvent<PhotoCraftVersionEvent>(EV.photocraftVersion, (event) => {
        useWorkspaceStore.getState().applyPhotoCraftVersion(event);
      })
    );

    offs.push(
      onEvent<PhotoCraftStatus>(EV.photocraftStatus, (status) => {
        useLibraryStore.getState().setPhotoCraftStatus(status);
      })
    );

    offs.push(
      onEvent(EV.requestFlush, () => {
        void (async () => {
          try {
            await useWorkspaceStore.getState().flush('flush');
          } finally {
            try {
              await api.flushDone();
            } catch {
              // 忽略：可能不在 Electron 环境
            }
          }
        })();
      })
    );

    return () => {
      for (const off of offs) off();
    };
  }, []);
}

export function App() {
  const ready = useWorkspaceStore((state) => state.ready);
  const current = useWorkspaceStore((state) => state.current);
  const chatOpen = useUiStore((state) => state.chatOpen);

  useThemeEffect();
  useBackendEvents();
  useCanvasShortcuts();

  useEffect(() => {
    void useWorkspaceStore.getState().init();
  }, []);

  if (!ready) {
    return (
      <div className="flex h-full items-center justify-center bg-app">
        <div className="flex flex-col items-center gap-3 text-ink3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent text-[color:var(--accent-contrast)] shadow-sm">
            <Layers className="h-5 w-5" />
          </div>
          <div className="text-[12.5px]">{t('common.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <>
      {!current ? (
        <ProjectHub />
      ) : (
        <div className="relative h-full bg-app">
          <div hidden={chatOpen} className={chatOpen ? undefined : 'flex h-full flex-col'}>
            <TopBar />
            <div className="flex min-h-0 flex-1">
              <LeftPanel />
              <main className="relative min-w-0 flex-1">
                <CanvasView key={current.id} projectId={current.id} />
              </main>
              <Inspector />
            </div>
          </div>
          <div hidden={!chatOpen} className={chatOpen ? 'flex h-full' : undefined}>
            <ChatPage key={current.id} projectId={current.id} />
          </div>
        </div>
      )}
      <Toasts />
      <ConfirmHost />
      <Lightbox />
      <SettingsDialog />
      <PhotoCraftGuide />
    </>
  );
}
