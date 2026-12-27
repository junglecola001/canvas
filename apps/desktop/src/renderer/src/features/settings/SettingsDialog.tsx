import { useEffect, useState } from 'react';
import {
  Database,
  Download,
  FileText,
  FolderOpen,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-react';
import type { PhotoCraftStatus, ProviderInput, ProviderRecord, ThemeMode } from '../../../../shared/api';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { parseListInput } from '../../lib/format';
import { Modal } from '../../components/Modal';
import { Badge, Button, Field, IconButton, Spinner, TextArea, TextInput, cn } from '../../components/primitives';
import { useLibraryStore } from '../../stores/library';
import { useUiStore, type SettingsTab } from '../../stores/ui';

const STATUS_TONES: Record<PhotoCraftStatus['status'], 'ok' | 'neutral' | 'err' | 'warn'> = {
  ready: 'ok',
  not_installed: 'neutral',
  invalid: 'err',
  incompatible: 'warn'
};

interface ProviderFormState {
  name: string;
  baseUrl: string;
  apiKey: string;
  modelsText: string;
  supportsEdit: boolean;
  maxRefs: string;
  sizesText: string;
  qualitiesText: string;
  maxImages: string;
}

const EMPTY_PROVIDER_FORM: ProviderFormState = {
  name: '',
  baseUrl: '',
  apiKey: '',
  modelsText: '',
  supportsEdit: false,
  maxRefs: '2',
  sizesText: '1024x1024',
  qualitiesText: '',
  maxImages: '4'
};

function ProviderSettings() {
  const providers = useLibraryStore((state) => state.providers);
  const toast = useUiStore((state) => state.toast);
  const confirm = useUiStore((state) => state.confirm);
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [form, setForm] = useState<ProviderFormState>(EMPTY_PROVIDER_FORM);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);

  const editing: ProviderRecord | null = editingId && editingId !== 'new' ? (providers.find((item) => item.id === editingId) ?? null) : null;

  useEffect(() => {
    if (editingId === null) return;
    if (editing) {
      setForm({
        name: editing.name,
        baseUrl: editing.baseUrl,
        apiKey: '',
        modelsText: editing.models.join('\n'),
        supportsEdit: editing.capabilities.supportsEdit,
        maxRefs: String(editing.capabilities.maxReferenceImages || 1),
        sizesText: editing.capabilities.sizes.join(', '),
        qualitiesText: editing.capabilities.qualities.join(', '),
        maxImages: String(editing.capabilities.maxImagesPerRequest || 4)
      });
    } else {
      setForm(EMPTY_PROVIDER_FORM);
    }
  }, [editingId]);

  const loadProviders = () => useLibraryStore.getState().loadProviders();

  const save = async () => {
    setSaving(true);
    try {
      const payload: ProviderInput = {
        id: editing?.id,
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() ? form.apiKey.trim() : undefined,
        models: parseListInput(form.modelsText),
        capabilities: {
          supportsEdit: form.supportsEdit,
          maxReferenceImages: Math.max(1, Math.floor(Number(form.maxRefs) || 1)),
          sizes: parseListInput(form.sizesText),
          qualities: parseListInput(form.qualitiesText),
          maxImagesPerRequest: Math.max(1, Math.floor(Number(form.maxImages) || 1))
        }
      };
      await api.providersSave(payload);
      await loadProviders();
      toast(t('settings.providers.saved'), 'success');
      setEditingId(null);
      setForm(EMPTY_PROVIDER_FORM);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  const fetchModels = async () => {
    setFetching(true);
    try {
      const models = await api.providersFetchModels({
        providerId: editing?.id,
        baseUrl: form.baseUrl.trim() || undefined,
        apiKey: form.apiKey.trim() || undefined
      });
      setForm((prev) => ({ ...prev, modelsText: models.join('\n') }));
      toast(t('settings.providers.fetched', { count: models.length }), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setFetching(false);
    }
  };

  const deleteKey = async (provider: ProviderRecord) => {
    const result = await confirm({
      title: t('settings.providers.deleteKeyConfirmTitle'),
      message: t('settings.providers.deleteKeyConfirmMessage'),
      tone: 'danger',
      confirmLabel: t('settings.providers.deleteKey')
    });
    if (!result.confirmed) return;
    try {
      await api.providersDeleteKey(provider.id);
      await loadProviders();
      toast(t('settings.providers.keyDeleted'), 'info');
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const deleteProvider = async (provider: ProviderRecord) => {
    const result = await confirm({
      title: t('settings.providers.deleteConfirmTitle'),
      message: t('settings.providers.deleteConfirmMessage', { name: provider.name }),
      tone: 'danger',
      confirmLabel: t('settings.providers.delete')
    });
    if (!result.confirmed) return;
    try {
      await api.providersDelete(provider.id);
      await loadProviders();
      toast(t('settings.providers.deleted'), 'info');
      setEditingId(null);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  if (editingId !== null) {
    return (
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-ink">{editing ? `${t('settings.providers.edit')}：${editing.name}` : t('settings.providers.add')}</h3>
          <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
            {t('settings.providers.backToList')}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('settings.providers.name')}>
            <TextInput data-autofocus value={form.name} maxLength={80} placeholder={t('settings.providers.namePlaceholder')} onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} />
          </Field>
          <Field label={t('settings.providers.baseUrl')}>
            <TextInput value={form.baseUrl} placeholder={t('settings.providers.baseUrlPlaceholder')} onChange={(event) => setForm((prev) => ({ ...prev, baseUrl: event.target.value }))} />
          </Field>
        </div>

        <Field
          label={t('settings.providers.apiKey')}
          hint={editing?.hasKey ? t('settings.providers.apiKeyKeep', { hint: editing.keyHint ?? '••••' }) : t('settings.providers.keyNotice')}
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={form.apiKey}
            placeholder={editing?.hasKey ? t('settings.providers.apiKeyKeep', { hint: editing.keyHint ?? '••••' }) : t('settings.providers.apiKeyNewPlaceholder')}
            onChange={(event) => setForm((prev) => ({ ...prev, apiKey: event.target.value }))}
          />
        </Field>

        <Field label={t('settings.providers.models')} hint={t('settings.providers.modelsHint')}>
          <div className="flex items-start gap-2">
            <TextArea rows={4} value={form.modelsText} placeholder={t('settings.providers.modelsPlaceholder')} onChange={(event) => setForm((prev) => ({ ...prev, modelsText: event.target.value }))} />
            <Button variant="secondary" className="flex-none" icon={fetching ? undefined : <RefreshCw className="h-3.5 w-3.5" />} loading={fetching} onClick={() => void fetchModels()}>
              {fetching ? t('settings.providers.fetching') : t('settings.providers.fetchModels')}
            </Button>
          </div>
        </Field>

        <div className="rounded-xl border border-line bg-panel2/40 p-3">
          <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-ink">
            <input type="checkbox" className="mt-0.5" checked={form.supportsEdit} onChange={(event) => setForm((prev) => ({ ...prev, supportsEdit: event.target.checked }))} />
            <span>{t('settings.providers.supportsEdit')}</span>
          </label>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field label={t('settings.providers.maxRefs')}>
              <TextInput type="number" min={1} max={10} disabled={!form.supportsEdit} value={form.maxRefs} onChange={(event) => setForm((prev) => ({ ...prev, maxRefs: event.target.value }))} />
            </Field>
            <Field label={t('settings.providers.maxImages')}>
              <TextInput type="number" min={1} max={8} value={form.maxImages} onChange={(event) => setForm((prev) => ({ ...prev, maxImages: event.target.value }))} />
            </Field>
            <Field label={t('settings.providers.sizes')} hint={t('settings.providers.listsHint')}>
              <TextInput value={form.sizesText} placeholder="1024x1024, 1024x1536" onChange={(event) => setForm((prev) => ({ ...prev, sizesText: event.target.value }))} />
            </Field>
            <Field label={t('settings.providers.qualities')} hint={t('settings.providers.qualitiesHint')}>
              <TextInput value={form.qualitiesText} placeholder="standard, high" onChange={(event) => setForm((prev) => ({ ...prev, qualitiesText: event.target.value }))} />
            </Field>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {editing && (
            <>
              {editing.hasKey && (
                <Button variant="ghost" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => void deleteKey(editing)}>
                  {t('settings.providers.deleteKey')}
                </Button>
              )}
              <Button variant="ghost" className="text-err hover:bg-errsoft" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => void deleteProvider(editing)}>
                {t('settings.providers.delete')}
              </Button>
            </>
          )}
          <div className="flex-1" />
          <Button variant="secondary" onClick={() => setEditingId(null)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            {t('settings.providers.save')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[14px] font-semibold text-ink">{t('settings.tabs.providers')}</h3>
          <p className="mt-0.5 text-[11.5px] text-ink3">{t('settings.providers.keyNotice')}</p>
        </div>
        <Button variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditingId('new')}>
          {t('settings.providers.add')}
        </Button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line2 bg-panel2/40 px-4 py-10 text-center text-[12.5px] leading-relaxed text-ink3">{t('settings.providers.empty')}</div>
      ) : (
        <div className="flex flex-col gap-2">
          {providers.map((provider) => (
            <div key={provider.id} className="rounded-xl border border-line bg-panel p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold text-ink">{provider.name}</span>
                    {provider.hasKey ? <Badge tone="ok">{t('settings.providers.hasKey', { hint: provider.keyHint ?? '••••' })}</Badge> : <Badge tone="warn">{t('settings.providers.noKey')}</Badge>}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-ink3">{provider.baseUrl}</div>
                </div>
                <div className="flex flex-none items-center gap-0.5">
                  <IconButton label={t('settings.providers.editButton')} onClick={() => setEditingId(provider.id)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </IconButton>
                  {provider.hasKey && (
                    <IconButton label={t('settings.providers.deleteKey')} onClick={() => void deleteKey(provider)}>
                      <KeyRound className="h-3.5 w-3.5" />
                    </IconButton>
                  )}
                  <IconButton label={t('settings.providers.delete')} tone="danger" onClick={() => void deleteProvider(provider)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {provider.models.slice(0, 6).map((model) => (
                  <Badge key={model} tone="neutral">
                    {model}
                  </Badge>
                ))}
                {provider.models.length > 6 && <Badge tone="neutral">+{provider.models.length - 6}</Badge>}
                {provider.models.length === 0 && <span className="text-[11px] text-ink3">{t('settings.providers.models')}：—</span>}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-ink3">
                <Badge tone={provider.capabilities.supportsEdit ? 'accent' : 'neutral'}>
                  {provider.capabilities.supportsEdit ? `图生图 · 最多 ${provider.capabilities.maxReferenceImages} 张参考图` : '仅文生图'}
                </Badge>
                <span>尺寸：{provider.capabilities.sizes.join(' / ')}</span>
                <span>· 单次最多 {provider.capabilities.maxImagesPerRequest} 张</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PhotoCraftSettings() {
  const status = useLibraryStore((state) => state.photoCraftStatus);
  const setStatus = useLibraryStore((state) => state.setPhotoCraftStatus);
  const toast = useUiStore((state) => state.toast);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void useLibraryStore.getState().loadPhotoCraftStatus(true);
  }, []);

  const applyPath = async (target: string | null) => {
    setBusy('path');
    try {
      const next = await api.photocraftSetPath(target);
      setStatus(next);
      if (target) toast(next.message, next.status === 'ready' ? 'success' : 'warning');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const chooseExe = async () => {
    const filePath = await api.chooseExecutable();
    if (filePath) await applyPath(filePath);
  };

  const redetect = async () => {
    setBusy('redetect');
    try {
      setStatus(await api.photocraftRedetect());
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <h3 className="text-[14px] font-semibold text-ink">{t('settings.tabs.photocraft')}</h3>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink3">{t('settings.photocraft.note')}</p>
      </div>

      {!status ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-line bg-panel2/40 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-ink2">{t('settings.photocraft.status')}</span>
              <Badge tone={STATUS_TONES[status.status]}>{t(`settings.photocraft.status.${status.status}` as Parameters<typeof t>[0])}</Badge>
            </div>
            <div className="mt-2.5 text-[12.5px] leading-relaxed text-ink">{status.message}</div>
            <dl className="mt-3 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
              <dt className="text-ink3">{t('settings.photocraft.path')}</dt>
              <dd className="font-mono text-[11px] break-all text-ink2">{status.path ?? '—'}</dd>
              <dt className="text-ink3">{t('settings.photocraft.version')}</dt>
              <dd className="text-ink2">{status.version ?? '—'}</dd>
              <dt className="text-ink3">{t('settings.photocraft.source')}</dt>
              <dd className="text-ink2">{status.source ? t(`settings.photocraft.source.${status.source}` as Parameters<typeof t>[0]) : t('settings.photocraft.source.none')}</dd>
              <dt className="text-ink3">{t('settings.photocraft.controlNote')}</dt>
              <dd className="text-[11.5px] leading-snug text-ink2">{status.controlNote}</dd>
            </dl>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" icon={<FolderOpen className="h-3.5 w-3.5" />} loading={busy === 'path'} onClick={() => void chooseExe()}>
              {t('settings.photocraft.chooseExe')}
            </Button>
            <Button variant="secondary" icon={<RefreshCw className={cn('h-3.5 w-3.5', busy === 'redetect' && 'spin')} />} disabled={busy !== null} onClick={() => void redetect()}>
              {t('settings.photocraft.redetect')}
            </Button>
            <Button variant="secondary" icon={<Download className="h-3.5 w-3.5" />} onClick={() => void api.photocraftOpenDownloadPage().catch((error) => toast(errorMessage(error), 'error'))}>
              {t('settings.photocraft.openDownload')}
            </Button>
            {status.path && status.source === 'config' && (
              <Button variant="ghost" onClick={() => void applyPath(null)}>
                {t('settings.photocraft.clear')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const THEME_OPTIONS: Array<{ value: ThemeMode; labelKey: 'theme.light' | 'theme.dark' | 'theme.system' }> = [
  { value: 'light', labelKey: 'theme.light' },
  { value: 'dark', labelKey: 'theme.dark' },
  { value: 'system', labelKey: 'theme.system' }
];

function GeneralSettings() {
  const info = useLibraryStore((state) => state.info);
  const config = useLibraryStore((state) => state.config);
  const themeMode = useUiStore((state) => state.themeMode);
  const setThemeMode = useUiStore((state) => state.setThemeMode);
  const toast = useUiStore((state) => state.toast);
  const [gcResult, setGcResult] = useState<string | null>(null);
  const [gcBusy, setGcBusy] = useState(false);
  if (!config || !info) return null;

  const chooseTheme = (mode: ThemeMode) => {
    setThemeMode(mode);
    void useLibraryStore.getState().updateConfig({ theme: mode });
  };

  const chooseOutputDir = async () => {
    try {
      const dir = await api.chooseDirectory(t('settings.general.outputDir'));
      if (!dir) return;
      await useLibraryStore.getState().updateConfig({ outputDir: dir });
      toast(t('settings.general.outputDirSaved'), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  const clearOutputDir = async () => {
    await useLibraryStore.getState().updateConfig({ outputDir: null });
  };

  const runGc = async () => {
    setGcBusy(true);
    try {
      const result = await api.assetsGc();
      setGcResult(
        t('settings.general.gcResult', {
          scanned: result.scanned,
          deleted: result.deletedAssets,
          mb: (result.freedBytes / 1024 / 1024).toFixed(1),
          keptReferenced: result.keptReferenced,
          keptRecent: result.keptRecent
        })
      );
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setGcBusy(false);
    }
  };

  const openPath = (target: string) => {
    void api.appOpenPath(target).catch((error) => toast(errorMessage(error), 'error'));
  };

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-[14px] font-semibold text-ink">{t('settings.tabs.general')}</h3>
      <Field label={t('settings.general.theme')}>
        <div className="flex gap-1.5">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={cn(
                'flex h-8 flex-1 items-center justify-center rounded-lg border text-[12.5px] transition-colors',
                themeMode === option.value ? 'border-accent bg-accentsoft font-medium text-accent' : 'border-line bg-panel text-ink2 hover:bg-panel2'
              )}
              onClick={() => chooseTheme(option.value)}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
      </Field>

      <Field label={t('settings.general.outputDir')} hint={t('settings.general.outputDirHint')}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="input-base flex min-w-[220px] flex-1 items-center truncate font-mono text-[11px] text-ink2" title={config.outputDir ?? ''}>
            {config.outputDir ?? t('settings.general.outputDirPlaceholder')}
          </div>
          <Button
            size="sm"
            variant="primary"
            aria-label={t('settings.general.chooseOutputDir')}
            icon={<FolderOpen className="h-3 w-3" />}
            onClick={() => void chooseOutputDir()}
          >
            {t('settings.general.chooseOutputDir')}
          </Button>
          {config.outputDir && (
            <>
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('settings.general.openOutputDir')}
                disabled={!info.isElectron}
                onClick={() => openPath(config.outputDir as string)}
              >
                {t('settings.general.openOutputDir')}
              </Button>
              <Button size="sm" variant="ghost" aria-label={t('settings.general.clearOutputDir')} onClick={() => void clearOutputDir()}>
                {t('settings.general.clearOutputDir')}
              </Button>
            </>
          )}
        </div>
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('settings.general.concurrency')} hint={t('settings.general.concurrencyHint')}>
          <TextInput
            type="number"
            min={1}
            max={6}
            value={config.concurrency}
            onChange={(event) => {
              const value = Math.min(6, Math.max(1, Math.floor(Number(event.target.value) || 1)));
              void useLibraryStore.getState().updateConfig({ concurrency: value });
            }}
          />
        </Field>
        <Field label={t('settings.general.retention')} hint={t('settings.general.retentionHint')}>
          <TextInput
            type="number"
            min={0}
            max={365}
            value={config.retentionDays}
            onChange={(event) => {
              const value = Math.min(365, Math.max(0, Math.floor(Number(event.target.value) || 0)));
              void useLibraryStore.getState().updateConfig({ retentionDays: value });
            }}
          />
        </Field>
      </div>

      <div className="rounded-xl border border-line bg-panel2/40 p-4">
        <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink">
          <Database className="h-3.5 w-3.5 text-ink3" />
          {t('settings.general.storage')}
        </div>
        <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 text-[11.5px]">
          <dt className="text-ink3">{t('settings.general.dataDir')}</dt>
          <dd className="font-mono text-[11px] break-all text-ink2">{info.dataDir}</dd>
          <dt className="text-ink3">{t('settings.general.configPath')}</dt>
          <dd className="font-mono text-[11px] break-all text-ink2">{info.configPath}</dd>
          <dt className="text-ink3">{t('settings.general.dbPath')}</dt>
          <dd className="font-mono text-[11px] break-all text-ink2">{info.dbPath}</dd>
          <dt className="text-ink3">{t('settings.general.logsDir')}</dt>
          <dd className="font-mono text-[11px] break-all text-ink2">{info.logsDir}</dd>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<FolderOpen className="h-3 w-3" />} disabled={!info.isElectron} onClick={() => openPath(info.dataDir)}>
            {t('settings.general.openData')}
          </Button>
          <Button size="sm" variant="secondary" icon={<FileText className="h-3 w-3" />} disabled={!info.isElectron} onClick={() => openPath(info.logsDir)}>
            {t('settings.general.openLogs')}
          </Button>
          <Button size="sm" variant="secondary" icon={<Trash2 className="h-3 w-3" />} loading={gcBusy} onClick={() => void runGc()}>
            {t('settings.general.gc')}
          </Button>
        </div>
        {gcResult && <div className="mt-2 text-[11.5px] leading-relaxed text-ink2">{gcResult}</div>}
      </div>
    </div>
  );
}

function AboutSettings() {
  const info = useLibraryStore((state) => state.info);
  if (!info) return null;
  return (
    <div className="flex flex-col gap-3.5">
      <h3 className="text-[14px] font-semibold text-ink">Canvas</h3>
      <p className="text-[12.5px] leading-relaxed text-ink2">{t('settings.about.note')}</p>
      <dl className="grid grid-cols-[100px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
        <dt className="text-ink3">{t('settings.about.version')}</dt>
        <dd className="text-ink2">{info.version}</dd>
        <dt className="text-ink3">{t('settings.about.arch')}</dt>
        <dd className="text-ink2">
          {info.platform} · {info.arch}
          {info.versions.electron ? ` · Electron ${info.versions.electron}` : ''}
          {info.versions.chrome ? ` · Chromium ${info.versions.chrome}` : ''}
        </dd>
      </dl>
      <p className="text-[11.5px] leading-relaxed text-ink3">{t('settings.about.license')}</p>
    </div>
  );
}

const TABS: Array<{ id: SettingsTab; labelKey: Parameters<typeof t>[0] }> = [
  { id: 'providers', labelKey: 'settings.tabs.providers' },
  { id: 'photocraft', labelKey: 'settings.tabs.photocraft' },
  { id: 'general', labelKey: 'settings.tabs.general' },
  { id: 'about', labelKey: 'settings.tabs.about' }
];

/** 设置弹层：模型渠道 / PhotoCraft / 通用与数据 / 关于。 */
export function SettingsDialog() {
  const open = useUiStore((state) => state.settingsOpen);
  const tab = useUiStore((state) => state.settingsTab);
  const setTab = useUiStore((state) => state.setSettingsTab);
  const close = useUiStore((state) => state.closeSettings);
  if (!open) return null;
  return (
    <Modal open={open} title={t('settings.title')} onClose={close} width={820} bodyClassName="p-0 overflow-hidden">
      <div className="flex min-h-[540px] w-full">
        <nav className="flex w-[158px] flex-none flex-col gap-1 border-r border-line bg-panel2/40 p-2.5" aria-label={t('settings.title')}>
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn(
                'flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors',
                tab === item.id ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink'
              )}
              onClick={() => setTab(item.id)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </nav>
        <div className="thin-scroll max-h-[72vh] min-h-0 flex-1 overflow-y-auto p-5">
          {tab === 'providers' && <ProviderSettings />}
          {tab === 'photocraft' && <PhotoCraftSettings />}
          {tab === 'general' && <GeneralSettings />}
          {tab === 'about' && <AboutSettings />}
        </div>
      </div>
    </Modal>
  );
}
