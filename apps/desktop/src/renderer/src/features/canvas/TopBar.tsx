import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  Download,
  FolderOpen,
  History,
  MessageCircle,
  Moon,
  Paintbrush,
  Pencil,
  Redo2,
  Settings,
  Sun,
  Undo2
} from 'lucide-react';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { Modal } from '../../components/Modal';
import { Button, IconButton, Spinner, TextInput, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { usePhotoCraftActions } from '../photocraft/usePhotoCraft';
import { BackupsDialog } from '../projects/BackupsDialog';

export function TopBar() {
  const current = useWorkspaceStore((state) => state.current);
  const doc = useWorkspaceStore((state) => state.doc);
  const saveState = useWorkspaceStore((state) => state.saveState);
  const saveError = useWorkspaceStore((state) => state.saveError);
  const canUndo = useWorkspaceStore((state) => state.canUndo);
  const canRedo = useWorkspaceStore((state) => state.canRedo);
  const undoLabel = useWorkspaceStore((state) => state.undoLabel);
  const redoLabel = useWorkspaceStore((state) => state.redoLabel);
  const undo = useWorkspaceStore((state) => state.undo);
  const redo = useWorkspaceStore((state) => state.redo);
  const flush = useWorkspaceStore((state) => state.flush);
  const closeProject = useWorkspaceStore((state) => state.closeProject);
  const renameProject = useWorkspaceStore((state) => state.renameProject);
  const exportPackage = useWorkspaceStore((state) => state.exportPackage);
  const selectedNodeIds = useWorkspaceStore((state) => state.selectedNodeIds);

  const leftPanelOpen = useUiStore((state) => state.leftPanelOpen);
  const leftTab = useUiStore((state) => state.leftTab);
  const toggleLeftPanel = useUiStore((state) => state.toggleLeftPanel);
  const chatOpen = useUiStore((state) => state.chatOpen);
  const toggleChat = useUiStore((state) => state.toggleChat);
  const openSettings = useUiStore((state) => state.openSettings);
  const resolvedTheme = useUiStore((state) => state.resolvedTheme);
  const setThemeMode = useUiStore((state) => state.setThemeMode);
  const toast = useUiStore((state) => state.toast);
  const { edit, busy } = usePhotoCraftActions();

  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const openBackups = () => setBackupsOpen(true);
    window.addEventListener('canvas:open-backups', openBackups);
    return () => window.removeEventListener('canvas:open-backups', openBackups);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  if (!current || !doc) return null;

  const selectedImage = selectedNodeIds.length === 1 ? doc.nodes.find((node) => node.id === selectedNodeIds[0] && node.type === 'image') : undefined;
  const editing = selectedImage && selectedImage.type === 'image' ? busy[selectedImage.id] === 'edit' : false;

  let saveLabel: string;
  if (saveState === 'saved') saveLabel = t('topbar.save.saved');
  else if (saveState === 'saving') saveLabel = t('topbar.save.saving');
  else if (saveState === 'error') saveLabel = `${t('topbar.save.error')}：${saveError ?? ''}`;
  else saveLabel = t('topbar.save.dirty');

  const startRename = () => {
    setRenameValue(current.name);
    setRenameOpen(true);
    setMenuOpen(false);
  };

  const submitRename = async () => {
    const value = renameValue.trim();
    if (!value) return;
    setRenaming(true);
    try {
      await renameProject(value);
      setRenameOpen(false);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setRenaming(false);
    }
  };

  const toggleTheme = () => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark';
    setThemeMode(next);
    void useLibraryStore.getState().updateConfig({ theme: next });
  };

  return (
    <header className="relative z-30 flex h-12 flex-none items-center gap-1.5 border-b border-line bg-panel px-2.5 select-none">
      <IconButton label={t('topbar.backToHub')} onClick={() => void closeProject()}>
        <ArrowLeft className="h-4 w-4" />
      </IconButton>

      <div className="relative" ref={menuRef}>
        <button
          type="button"
          className="focus-ring flex h-8 max-w-[240px] items-center gap-1.5 rounded-lg px-2 text-[13px] font-semibold text-ink hover:bg-panel2"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <span className="truncate">{current.name}</span>
          <ChevronDown className="h-3.5 w-3.5 flex-none text-ink3" />
        </button>
        {menuOpen && (
          <div className="animate-pop absolute top-full left-0 mt-1 w-[210px] overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-[var(--shadow-md)]" role="menu">
            <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink" onClick={startRename}>
              <Pencil className="h-3.5 w-3.5" />
              {t('common.rename')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink"
              onClick={() => {
                setMenuOpen(false);
                setBackupsOpen(true);
              }}
            >
              <History className="h-3.5 w-3.5" />
              {t('inspector.backups')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink"
              onClick={() => {
                setMenuOpen(false);
                void exportPackage();
              }}
            >
              <Download className="h-3.5 w-3.5" />
              {t('inspector.exportPackage')}
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        className={cn('ml-1 hidden max-w-[220px] items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] lg:flex', saveState === 'error' ? 'text-err hover:bg-errsoft' : 'text-ink3 hover:bg-panel2')}
        title={saveState === 'error' ? t('topbar.save.retry') : saveLabel}
        onClick={() => void flush('manual')}
      >
        <span
          className={cn(
            'h-1.5 w-1.5 flex-none rounded-full',
            saveState === 'saved' ? 'bg-ok' : saveState === 'saving' ? 'bg-info pulse' : saveState === 'error' ? 'bg-err' : 'bg-warn'
          )}
        />
        <span className="truncate">{saveLabel}</span>
      </button>

      <div className="flex-1" />

      <button
        type="button"
        className={cn(
          'focus-ring flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
          leftPanelOpen && leftTab === 'prompts' ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
        )}
        onClick={() => toggleLeftPanel('prompts')}
      >
        <BookOpen className="h-3.5 w-3.5" />
        {t('topbar.prompts')}
      </button>
      <button
        type="button"
        className={cn(
          'focus-ring flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
          leftPanelOpen && leftTab === 'folders' ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
        )}
        onClick={() => toggleLeftPanel('folders')}
      >
        <FolderOpen className="h-3.5 w-3.5" />
        {t('topbar.folders')}
      </button>

      <button
        type="button"
        aria-pressed={chatOpen}
        className={cn(
          'focus-ring flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors',
          chatOpen ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
        )}
        onClick={toggleChat}
      >
        <MessageCircle className="h-3.5 w-3.5" />
        生图对话
      </button>

      <span className="mx-1 h-5 w-px bg-line" />

      <IconButton label={undoLabel ? `${t('topbar.undo')}：${undoLabel}` : t('topbar.undo')} disabled={!canUndo} onClick={undo}>
        <Undo2 className="h-4 w-4" />
      </IconButton>
      <IconButton label={redoLabel ? `${t('topbar.redo')}：${redoLabel}` : t('topbar.redo')} disabled={!canRedo} onClick={redo}>
        <Redo2 className="h-4 w-4" />
      </IconButton>

      <span className="mx-1 h-5 w-px bg-line" />

      <Button
        variant="secondary"
        size="sm"
        className="h-8"
        icon={editing ? <Spinner size={13} /> : <Paintbrush className="h-3.5 w-3.5" />}
        disabled={!selectedImage || editing}
        title={selectedImage ? t('topbar.photoCraftEdit') : t('inspector.noSelectionHint')}
        onClick={() => {
          if (selectedImage && selectedImage.type === 'image') void edit(selectedImage);
        }}
      >
        {t('topbar.photoCraftEdit')}
      </Button>

      <IconButton label={t('theme.label')} onClick={toggleTheme}>
        {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </IconButton>
      <IconButton label={t('topbar.settings')} onClick={() => openSettings()}>
        <Settings className="h-4 w-4" />
      </IconButton>

      <Modal
        open={renameOpen}
        title={t('hub.renameTitle')}
        onClose={() => setRenameOpen(false)}
        width={420}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenameOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" loading={renaming} onClick={() => void submitRename()}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <TextInput
          data-autofocus
          value={renameValue}
          maxLength={120}
          placeholder={t('hub.renamePlaceholder')}
          onChange={(event) => setRenameValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitRename();
          }}
        />
      </Modal>

      <BackupsDialog open={backupsOpen} projectId={current.id} onClose={() => setBackupsOpen(false)} />
    </header>
  );
}

void api;
