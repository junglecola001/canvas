import { BookOpen, FolderOpen, PanelLeftClose } from 'lucide-react';
import { PANEL_WIDTH_LIMITS } from '../../../../shared/api';
import { t } from '../../i18n';
import { IconButton, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { FolderPanel } from '../folders/FolderPanel';
import { PromptPanel } from '../prompts/PromptPanel';
import { ResizeHandle } from './ResizeHandle';

/** 左侧面板：提示词库 / 本地文件夹两个标签页。 */
export function LeftPanel() {
  const open = useUiStore((state) => state.leftPanelOpen);
  const tab = useUiStore((state) => state.leftTab);
  const setLeftTab = useUiStore((state) => state.setLeftTab);
  const closeLeftPanel = useUiStore((state) => state.closeLeftPanel);
  const width = useUiStore((state) => state.leftPanelWidth);
  const setWidth = useUiStore((state) => state.setLeftPanelWidth);
  if (!open) return null;
  return (
    <>
    <aside
      style={{ width }}
      className="flex h-full min-w-0 flex-none flex-col border-r border-line bg-panel"
      aria-label={tab === 'prompts' ? t('prompts.title') : t('folders.title')}
    >
      <div className="flex h-11 flex-none items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          className={cn(
            'focus-ring flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
            tab === 'prompts' ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
          )}
          onClick={() => setLeftTab('prompts')}
        >
          <BookOpen className="h-3.5 w-3.5" />
          {t('prompts.title')}
        </button>
        <button
          type="button"
          className={cn(
            'focus-ring flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
            tab === 'folders' ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
          )}
          onClick={() => setLeftTab('folders')}
        >
          <FolderOpen className="h-3.5 w-3.5" />
          {t('folders.title')}
        </button>
        <div className="flex-1" />
        <IconButton label={t('common.close')} onClick={closeLeftPanel}>
          <PanelLeftClose className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1">{tab === 'prompts' ? <PromptPanel /> : <FolderPanel />}</div>
    </aside>
    <ResizeHandle
      side="left"
      width={width}
      min={PANEL_WIDTH_LIMITS.left.min}
      max={PANEL_WIDTH_LIMITS.left.max}
      defaultWidth={PANEL_WIDTH_LIMITS.left.default}
      label={t('layout.resizeLeft')}
      onChange={setWidth}
      onCommit={() => {
        void useLibraryStore.getState().updateConfig({ leftPanelWidth: useUiStore.getState().leftPanelWidth });
      }}
    />
    </>
  );
}
