import { useEffect, useMemo, useState } from 'react';
import { Download, FilePlus2, Pencil, Plus, Search, Sparkles, Star, Trash2, Upload } from 'lucide-react';
import type { PromptPack, PromptPackPrompt } from '@canvas/canvas-core';
import { matchesPromptQuery } from '@canvas/canvas-core';
import type { CustomPrompt } from '../../../../shared/api';
import { BUILTIN_PACK_IDS } from '@canvas/prompt-packs';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { formatTime } from '../../lib/format';
import { Modal } from '../../components/Modal';
import { Badge, Button, Field, IconButton, Spinner, TextArea, TextInput, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

type PromptOriginArg = { kind: 'pack' | 'custom' | 'import'; packId?: string; promptId?: string };

function PromptEditorDialog({ open, editing, onClose }: { open: boolean; editing: CustomPrompt | null; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const toast = useUiStore((state) => state.toast);

  useEffect(() => {
    if (!open) return;
    setTitle(editing?.title ?? '');
    setCategory(editing?.category ?? '');
    setTags(editing?.tags.join(', ') ?? '');
    setText(editing?.text ?? '');
  }, [open, editing]);

  const submit = async () => {
    if (!title.trim()) {
      toast(t('prompts.form.titleRequired'), 'warning');
      return;
    }
    if (!text.trim()) {
      toast(t('prompts.form.textRequired'), 'warning');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        text: text.trim(),
        category: category.trim(),
        tags: tags
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean)
      };
      if (editing) await api.promptsUpdate({ id: editing.id, ...payload });
      else await api.promptsCreate(payload);
      await useLibraryStore.getState().loadPrompts();
      onClose();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? t('prompts.editPrompt') : t('prompts.newPrompt')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void submit()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t('prompts.form.title')}>
          <TextInput data-autofocus value={title} maxLength={120} placeholder={t('prompts.form.titlePlaceholder')} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('prompts.form.category')}>
            <TextInput value={category} maxLength={40} placeholder={t('prompts.form.categoryPlaceholder')} onChange={(event) => setCategory(event.target.value)} />
          </Field>
          <Field label={t('prompts.form.tags')} hint={t('prompts.form.tagsHint')}>
            <TextInput value={tags} placeholder="胶片, 暖色" onChange={(event) => setTags(event.target.value)} />
          </Field>
        </div>
        <Field label={t('prompts.form.text')}>
          <TextArea rows={6} value={text} maxLength={4000} placeholder={t('prompts.form.textPlaceholder')} onChange={(event) => setText(event.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function PromptPanel() {
  const promptLibrary = useLibraryStore((state) => state.promptLibrary);
  const favorites = useLibraryStore((state) => state.favorites);
  const loadPrompts = useLibraryStore((state) => state.loadPrompts);
  const toast = useUiStore((state) => state.toast);
  const confirm = useUiStore((state) => state.confirm);

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<CustomPrompt | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pack of promptLibrary.packs) {
      for (const prompt of pack.prompts) {
        const name = prompt.category.trim() || '未分类';
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    for (const prompt of promptLibrary.custom) {
      const name = prompt.category.trim() || '未分类';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).map(([name]) => name);
  }, [promptLibrary]);

  const builtinFiltered = useMemo(
    () =>
      promptLibrary.packs
        .map((pack) => ({
          pack,
          prompts: pack.prompts.filter((prompt) => {
            if (category !== '全部' && (prompt.category.trim() || '未分类') !== category) return false;
            if (favoritesOnly && !favoriteSet.has(`${pack.id}:${prompt.id}`)) return false;
            return matchesPromptQuery(prompt, query);
          })
        }))
        .filter((group) => group.prompts.length > 0),
    [promptLibrary.packs, category, favoritesOnly, favoriteSet, query]
  );

  const customFiltered = useMemo(
    () =>
      promptLibrary.custom.filter((prompt) => {
        if (category !== '全部' && (prompt.category.trim() || '未分类') !== category) return false;
        if (favoritesOnly && !favoriteSet.has(prompt.id)) return false;
        return matchesPromptQuery(prompt, query);
      }),
    [promptLibrary.custom, category, favoritesOnly, favoriteSet, query]
  );

  const totalShown = builtinFiltered.reduce((sum, group) => sum + group.prompts.length, 0) + customFiltered.length;

  const addToCanvas = (pack: PromptPack | null, prompt: PromptPackPrompt | CustomPrompt) => {
    const text = prompt.text;
    const origin: PromptOriginArg = pack ? { kind: 'pack', packId: pack.id, promptId: prompt.id } : { kind: 'custom' };
    useWorkspaceStore.getState().addPromptNode(text, origin as never);
  };

  const useToGenerate = (pack: PromptPack | null, prompt: PromptPackPrompt | CustomPrompt) => {
    const text = prompt.text;
    const origin: PromptOriginArg = pack ? { kind: 'pack', packId: pack.id, promptId: prompt.id } : { kind: 'custom' };
    useWorkspaceStore.getState().addPromptWithGenerator(text, origin as never);
  };

  const toggleFavorite = async (key: string) => {
    try {
      const result = await api.promptsToggleFavorite(key);
      useLibraryStore.getState().setFavorites(result.favoriteKeys);
      await loadPrompts();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const importPack = async () => {
    setBusyKey('import');
    try {
      const filePath = await api.choosePromptPackFile();
      if (!filePath) return;
      const result = await api.promptsImportFile(filePath);
      await loadPrompts();
      toast(t('prompts.imported', { name: result.packName, count: result.count }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const exportPack = async (pack: PromptPack) => {
    setBusyKey(`export:${pack.id}`);
    try {
      const destPath = await api.chooseSavePath({
        title: t('prompts.exportPack'),
        defaultPath: `${pack.id}.json`,
        filters: [{ name: t('dialog.promptPackExportFilters'), extensions: ['json'] }]
      });
      if (!destPath) return;
      const result = await api.promptsExportPack({ packId: pack.id, destPath });
      toast(t('prompts.exported', { path: result.path }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const exportCustom = async () => {
    if (promptLibrary.custom.length === 0) return;
    setBusyKey('export:custom');
    try {
      const destPath = await api.chooseSavePath({
        title: t('prompts.exportCustom'),
        defaultPath: 'canvas-custom-prompts.json',
        filters: [{ name: t('dialog.promptPackExportFilters'), extensions: ['json'] }]
      });
      if (!destPath) return;
      const result = await api.promptsExportPack({ promptIds: promptLibrary.custom.map((item) => item.id), destPath });
      toast(t('prompts.exported', { path: result.path }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const deletePack = async (pack: PromptPack) => {
    const result = await confirm({
      title: t('prompts.deletePack'),
      message: t('prompts.deletePackConfirm', { name: pack.name, count: pack.prompts.length }),
      tone: 'danger',
      confirmLabel: t('common.delete')
    });
    if (!result.confirmed) return;
    try {
      await api.promptsDeletePack(pack.id);
      await loadPrompts();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const deleteCustom = async (prompt: CustomPrompt) => {
    const result = await confirm({
      title: t('prompts.deletePromptConfirm', { title: prompt.title }),
      tone: 'danger',
      confirmLabel: t('common.delete')
    });
    if (!result.confirmed) return;
    try {
      await api.promptsDelete(prompt.id);
      await loadPrompts();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const renderPromptCard = (pack: PromptPack | null, prompt: PromptPackPrompt | CustomPrompt) => {
    const key = pack ? `${pack.id}:${prompt.id}` : prompt.id;
    const isFavorite = favoriteSet.has(key);
    return (
      <article key={key} data-testid="prompt-card" className="group rounded-xl border border-line bg-panel p-3 transition-[border-color,box-shadow] hover:border-line2 hover:shadow-[var(--shadow-sm)]">
        <div className="flex items-start justify-between gap-2">
          <h4 className="min-w-0 flex-1 text-[12.5px] leading-snug font-semibold text-ink">{prompt.title}</h4>
          <button
            type="button"
            aria-label={isFavorite ? t('prompts.unfavorite') : t('prompts.favorite')}
            aria-pressed={isFavorite}
            title={isFavorite ? t('prompts.unfavorite') : t('prompts.favorite')}
            className={cn('flex h-6 w-6 flex-none items-center justify-center rounded-md hover:bg-panel2', isFavorite ? 'text-warn' : 'text-ink3')}
            onClick={() => void toggleFavorite(key)}
          >
            <Star className={cn('h-3.5 w-3.5', isFavorite && 'fill-current')} />
          </button>
        </div>
        <p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-ink2">{prompt.text}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {prompt.category && <Badge tone="neutral">{prompt.category}</Badge>}
          {prompt.tags.slice(0, 4).map((tag) => (
            <span key={tag} className="rounded-md bg-panel2 px-1.5 py-0.5 text-[10.5px] text-ink3">
              #{tag}
            </span>
          ))}
        </div>
        <div className="mt-2.5 flex items-center gap-1.5">
          <Button size="sm" variant="secondary" className="flex-1" icon={<Plus className="h-3 w-3" />} onClick={() => addToCanvas(pack, prompt)}>
            {t('prompts.addToCanvas')}
          </Button>
          <Button size="sm" variant="primary" className="flex-1" icon={<Sparkles className="h-3 w-3" />} onClick={() => useToGenerate(pack, prompt)}>
            {t('prompts.useToGenerate')}
          </Button>
        </div>
      </article>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none flex-col gap-2 border-b border-line p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink3" />
          <input
            className="input-base h-8 pl-8"
            placeholder={t('prompts.searchPlaceholder')}
            aria-label={t('prompts.searchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="thin-scroll flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {['全部', ...categories].map((name) => (
            <button
              key={name}
              type="button"
              className={cn(
                'flex-none rounded-full px-2.5 py-1 text-[11.5px] transition-colors',
                category === name ? 'bg-accent font-medium text-[color:var(--accent-contrast)]' : 'bg-panel2 text-ink2 hover:text-ink'
              )}
              onClick={() => setCategory(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={favoritesOnly}
            className={cn(
              'flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] transition-colors',
              favoritesOnly ? 'bg-warnsoft text-warn' : 'text-ink2 hover:bg-panel2 hover:text-ink'
            )}
            onClick={() => setFavoritesOnly((value) => !value)}
          >
            <Star className={cn('h-3.5 w-3.5', favoritesOnly && 'fill-current')} />
            {t('prompts.favoritesOnly')}
          </button>
          <div className="flex-1" />
          <Button size="sm" variant="ghost" icon={busyKey === 'import' ? undefined : <Upload className="h-3 w-3" />} loading={busyKey === 'import'} onClick={() => void importPack()}>
            {t('prompts.importPack')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<FilePlus2 className="h-3 w-3" />}
            onClick={() => {
              setEditing(null);
              setEditorOpen(true);
            }}
          >
            {t('prompts.newPrompt')}
          </Button>
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-3">
        {totalShown === 0 && (
          <div className="rounded-xl border border-dashed border-line2 bg-panel2/50 px-4 py-8 text-center text-[12.5px] text-ink3">{t('prompts.empty')}</div>
        )}

        {customFiltered.length > 0 && (
          <section className="mb-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[12px] font-semibold text-ink">{t('prompts.customSection')}</h3>
                <Badge tone="neutral">{customFiltered.length}</Badge>
              </div>
              <Button size="sm" variant="ghost" icon={busyKey === 'export:custom' ? undefined : <Download className="h-3 w-3" />} loading={busyKey === 'export:custom'} onClick={() => void exportCustom()}>
                {t('prompts.exportCustom')}
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              {customFiltered.map((prompt) => (
                <div key={prompt.id} className="relative">
                  {renderPromptCard(null, prompt)}
                  <div className="absolute top-2 right-9 flex items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={t('prompts.editPrompt')}
                      title={t('prompts.editPrompt')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-ink3 hover:bg-panel2 hover:text-ink"
                      onClick={() => {
                        setEditing(prompt);
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-ink3 hover:bg-errsoft hover:text-err"
                      onClick={() => void deleteCustom(prompt)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="pointer-events-none absolute right-3 -bottom-0.5 text-[10px] text-ink3">{formatTime(prompt.updatedAt)}</div>
                </div>
              ))}
            </div>
          </section>
        )}

        {customFiltered.length === 0 && promptLibrary.custom.length === 0 && category === '全部' && !query && !favoritesOnly && (
          <div className="mb-4 rounded-xl border border-dashed border-line2 bg-panel2/40 px-3 py-2.5 text-[11.5px] leading-snug text-ink3">{t('prompts.emptyCustom')}</div>
        )}

        {builtinFiltered.map(({ pack, prompts }) => {
          const builtin = BUILTIN_PACK_IDS.includes(pack.id);
          return (
            <section key={pack.id} className="mb-4" data-testid={`pack-${pack.id}`}>
              <div className="mb-2 flex items-center gap-1.5">
                <h3 className="min-w-0 truncate text-[12px] font-semibold text-ink">{pack.name}</h3>
                <Badge tone="neutral" className="flex-none">
                  {prompts.length}
                </Badge>
                {!builtin && (
                  <Badge tone="info" className="flex-none">
                    导入
                  </Badge>
                )}
                <span className="min-w-0 flex-1 truncate text-[10.5px] text-ink3" title={`${t('prompts.license', { license: pack.license })}${pack.author ? ` · ${pack.author}` : ''}`}>
                  {pack.author ? `· ${pack.author}` : ''}
                </span>
                <IconButton label={t('prompts.exportPack')} disabled={busyKey === `export:${pack.id}`} onClick={() => void exportPack(pack)}>
                  {busyKey === `export:${pack.id}` ? <Spinner size={13} /> : <Download className="h-3.5 w-3.5" />}
                </IconButton>
                {!builtin && (
                  <IconButton label={t('prompts.deletePack')} tone="danger" onClick={() => void deletePack(pack)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                )}
              </div>
              <div className="flex flex-col gap-2">{prompts.map((prompt) => renderPromptCard(pack, prompt))}</div>
            </section>
          );
        })}
      </div>

      <PromptEditorDialog open={editorOpen} editing={editing} onClose={() => setEditorOpen(false)} />
    </div>
  );
}
