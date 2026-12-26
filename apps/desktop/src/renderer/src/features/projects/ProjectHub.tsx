import { useEffect, useState } from 'react';
import { Download, FolderOpen, Moon, Pencil, Plus, Settings, Sun, Trash2, Upload, Layers } from 'lucide-react';
import type { ProjectSummary } from '../../../../shared/api';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { formatTime } from '../../lib/format';
import { Modal } from '../../components/Modal';
import { Badge, Button, IconButton, Spinner, TextInput, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

export function ProjectHub() {
  const projects = useWorkspaceStore((state) => state.projects);
  const ready = useWorkspaceStore((state) => state.ready);
  const info = useLibraryStore((state) => state.info);
  const resolvedTheme = useUiStore((state) => state.resolvedTheme);
  const setThemeMode = useUiStore((state) => state.setThemeMode);
  const openSettings = useUiStore((state) => state.openSettings);
  const toast = useUiStore((state) => state.toast);
  const confirm = useUiStore((state) => state.confirm);

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    void useWorkspaceStore.getState().refreshProjects();
  }, []);

  const create = async () => {
    const value = name.trim();
    if (!value) return;
    setCreating(true);
    try {
      await useWorkspaceStore.getState().createProject(value);
      setName('');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setCreating(false);
    }
  };

  const exportProject = async (project: ProjectSummary) => {
    setBusyId(project.id);
    try {
      const destPath = await api.chooseSavePath({
        title: t('dialog.exportTitle'),
        defaultPath: `${project.name}.canvas.zip`,
        filters: [{ name: t('dialog.exportFilters'), extensions: ['zip'] }]
      });
      if (!destPath) return;
      const result = await api.projectsExportPackage({ projectId: project.id, destPath });
      toast(t('hub.exportDone', { path: result.path }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const importProject = async () => {
    try {
      const filePath = await api.choosePackageFile();
      if (!filePath) return;
      const result = await api.projectsImportPackage({ path: filePath });
      await useWorkspaceStore.getState().refreshProjects();
      toast(t('hub.importDone', { name: result.project.name, assets: result.importedAssets, missing: result.missingAssets }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const deleteProject = async (project: ProjectSummary) => {
    const result = await confirm({
      title: t('hub.deleteConfirmTitle'),
      message: t('hub.deleteConfirmMessage', { name: project.name }),
      tone: 'danger',
      confirmLabel: t('hub.delete'),
      checkboxLabel: t('hub.deleteExclusive')
    });
    if (!result.confirmed) return;
    try {
      await useWorkspaceStore.getState().deleteProject(project.id, result.checked);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const value = renameValue.trim();
    if (!value) return;
    setRenaming(true);
    try {
      await api.projectsRename(renameTarget.id, value);
      await useWorkspaceStore.getState().refreshProjects();
      setRenameTarget(null);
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
    <div className="thin-scroll relative h-full overflow-y-auto bg-app">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[280px] bg-gradient-to-b from-[var(--accent-soft)] to-transparent opacity-60" />
      <div className="relative mx-auto flex min-h-full w-full max-w-[1080px] flex-col px-8 py-8">
        <header className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-[color:var(--accent-contrast)] shadow-sm">
            <Layers className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-[18px] leading-tight font-semibold tracking-tight text-ink">{t('app.name')}</h1>
              {info && !info.isElectron && <Badge tone="warn">{t('app.mockBadge')}</Badge>}
            </div>
            <p className="text-[12px] text-ink2">{t('app.tagline')}</p>
          </div>
          <div className="flex-1" />
          <Button variant="secondary" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => void importProject()}>
            {t('hub.import')}
          </Button>
          <IconButton label={t('theme.label')} onClick={toggleTheme}>
            {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </IconButton>
          <IconButton label={t('topbar.settings')} onClick={() => openSettings()}>
            <Settings className="h-4 w-4" />
          </IconButton>
        </header>

        {info && !info.isElectron && <div className="mt-4 rounded-xl border border-line bg-panel/80 px-3.5 py-2 text-[11.5px] leading-relaxed text-ink2">{t('app.mockHint')}</div>}

        <section className="mt-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-semibold tracking-tight text-ink">{t('hub.title')}</h2>
            <p className="mt-1 text-[12.5px] text-ink2">{t('hub.subtitle')}</p>
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <TextInput value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder={t('hub.newProjectPlaceholder')} className="h-9 w-[240px]" aria-label={t('hub.newProjectPlaceholder')} />
            <Button type="submit" variant="primary" className="h-9" icon={<Plus className="h-4 w-4" />} loading={creating} disabled={!name.trim()}>
              {t('hub.create')}
            </Button>
          </form>
        </section>

        <section className="mt-5 flex-1 pb-10">
          {!ready ? (
            <div className="flex justify-center py-16 text-ink3">
              <Spinner size={22} />
            </div>
          ) : projects.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line2 bg-panel/60 px-6 py-16 text-center">
              <div className="text-[14px] font-semibold text-ink">{t('hub.empty')}</div>
              <div className="text-[12.5px] text-ink3">{t('hub.emptyHint')}</div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {projects.map((project) => (
                <article key={project.id} data-testid="project-card" className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--shadow-sm)] transition-[box-shadow,border-color] hover:border-line2 hover:shadow-[var(--shadow-md)]">
                  <button type="button" className="relative flex h-[132px] w-full items-center justify-center overflow-hidden bg-panel2" onClick={() => void useWorkspaceStore.getState().openProject(project.id)} aria-label={`${t('hub.open')} ${project.name}`}>
                    {project.thumbnailUrl ? (
                      <img src={project.thumbnailUrl} alt="" className="h-full w-full object-cover" draggable={false} />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-ink3">
                        <Layers className="h-7 w-7 opacity-50" />
                        <span className="text-[11px]">{t('hub.meta.nodes', { count: project.nodeCount })}</span>
                      </div>
                    )}
                  </button>
                  <div className="flex flex-1 flex-col p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <button type="button" className="min-w-0 flex-1 truncate text-left text-[13.5px] font-semibold text-ink hover:text-accent" title={project.name} onClick={() => void useWorkspaceStore.getState().openProject(project.id)}>
                        {project.name}
                      </button>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-ink3">
                      <span>{t('hub.meta.nodes', { count: project.nodeCount })}</span>
                      <span>·</span>
                      <span>{t('hub.meta.updated', { time: formatTime(project.updatedAt) })}</span>
                    </div>
                    <div className="mt-3 flex items-center gap-1">
                      <Button size="sm" variant="primary" icon={<FolderOpen className="h-3 w-3" />} onClick={() => void useWorkspaceStore.getState().openProject(project.id)}>
                        {t('hub.open')}
                      </Button>
                      <div className="flex-1" />
                      <IconButton
                        label={t('common.rename')}
                        onClick={() => {
                          setRenameTarget(project);
                          setRenameValue(project.name);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </IconButton>
                      <IconButton label={t('hub.export')} disabled={busyId === project.id} onClick={() => void exportProject(project)}>
                        {busyId === project.id ? <Spinner size={13} /> : <Download className="h-3.5 w-3.5" />}
                      </IconButton>
                      <IconButton label={t('hub.delete')} tone="danger" onClick={() => void deleteProject(project)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      <Modal
        open={renameTarget !== null}
        title={t('hub.renameTitle')}
        onClose={() => setRenameTarget(null)}
        width={420}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenameTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" loading={renaming} disabled={!renameValue.trim()} onClick={() => void submitRename()}>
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
    </div>
  );
}

void cn;
