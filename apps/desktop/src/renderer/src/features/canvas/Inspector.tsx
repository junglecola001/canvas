import { useMemo, useRef, useState } from 'react';
import {
  CloudDownload,
  Copy,
  Download,
  FolderInput,
  Image as ImageIcon,
  Link2,
  Paintbrush,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Type,
  Unlink,
  Upload,
  X
} from 'lucide-react';
import {
  getNode,
  resolveGeneratorInputs,
  resolveImageRef,
  imageNodeAssetIds,
  type CanvasNode,
  type FolderRefNode,
  type GeneratorNode,
  type ImageNode,
  type ProjectDocument,
  type PromptNode
} from '@canvas/canvas-core';
import { PANEL_WIDTH_LIMITS } from '../../../../shared/api';
import { t, type MessageKey } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { formatBytes, formatTime, shortId } from '../../lib/format';
import { imageVersionList } from '../../lib/imageVersions';
import { Badge, Button, Field, SectionTitle, Select, Spinner, TextArea, TextInput, cn } from '../../components/primitives';
import { deleteImageNode, duplicateImageNode, saveImageNodeAs } from '../assets/useImageNodeActions';
import { usePhotoCraftActions, useSessionForNode } from '../photocraft/usePhotoCraft';
import { isGenerationActive, nodeJobKey, useGenerationStore } from '../../stores/generation';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResizeHandle } from '../layout/ResizeHandle';

function captureDoc(): ProjectDocument | null {
  return useWorkspaceStore.getState().doc;
}

function commitField(label: string, before: ProjectDocument | null): void {
  useWorkspaceStore.getState().commitSnapshot(label, before);
}

const STATUS_TONES: Record<string, 'neutral' | 'warn' | 'ok' | 'err' | 'info'> = {
  queued: 'warn',
  preparing: 'warn',
  submitting: 'warn',
  running: 'warn',
  downloading: 'warn',
  succeeded: 'ok',
  failed: 'err',
  canceled: 'neutral',
  interrupted: 'warn'
};

function JobStatusBlock({ projectId, nodeId }: { projectId: string; nodeId: string }) {
  const key = nodeJobKey(projectId, nodeId);
  const job = useGenerationStore((state) => {
    const jobId = state.byNode[key];
    return jobId ? (state.jobs[jobId] ?? null) : null;
  });
  const cancel = useGenerationStore((state) => state.cancel);
  const retry = useGenerationStore((state) => state.retry);
  if (!job) return null;
  const active = isGenerationActive(job.status);
  return (
    <div className="rounded-xl border border-line bg-panel2/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
          {active && <Spinner size={12} />}
          {t(`status.${job.status}` as MessageKey)}
        </span>
        <Badge tone={STATUS_TONES[job.status] ?? 'neutral'}>{job.model}</Badge>
      </div>
      <div className="mt-1 text-[11px] text-ink3">
        {job.providerName || '—'} · {formatTime(job.createdAt)}
      </div>
      {job.error && (
        <div className="mt-2 rounded-lg bg-errsoft px-2.5 py-2 text-[11.5px] leading-snug text-err">
          <div className="font-medium">
            {t(`generation.error.${job.error.category}` as MessageKey)}
            {job.error.status ? `（HTTP ${job.error.status}）` : ''}
          </div>
          <div className="mt-0.5 break-words">{job.error.message}</div>
          {job.error.detail && <div className="mt-1 break-words opacity-80">{job.error.detail}</div>}
        </div>
      )}
      {job.status === 'succeeded' && (
        <div className="mt-2 text-[11.5px] text-ink2">
          {job.outputs.length} 张图片 · {formatTime(job.finishedAt)}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {active && (
          <Button size="sm" variant="secondary" icon={<Square className="h-3 w-3" />} onClick={() => void cancel(job.id)}>
            {t('node.generator.cancel')}
          </Button>
        )}
        {['failed', 'canceled', 'interrupted'].includes(job.status) && (
          <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3 w-3" />} onClick={() => void retry(job.id)}>
            {t('node.generator.retry')}
          </Button>
        )}
        {job.status === 'succeeded' && (
          <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3 w-3" />} onClick={() => void retry(job.id)}>
            {t('node.generator.rerun')}
          </Button>
        )}
      </div>
      {active && <div className="mt-2 text-[10.5px] leading-snug text-ink3">{t('generation.cancelNote')}</div>}
    </div>
  );
}

function GeneratorInspector({ node, doc, projectId }: { node: GeneratorNode; doc: ProjectDocument; projectId: string }) {
  const providers = useLibraryStore((state) => state.providers);
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const connectReference = useWorkspaceStore((state) => state.connectReference);
  const removeEdge = useWorkspaceStore((state) => state.removeEdge);
  const startForNode = useGenerationStore((state) => state.startForNode);
  const key = nodeJobKey(projectId, node.id);
  const job = useGenerationStore((state) => {
    const jobId = state.byNode[key];
    return jobId ? (state.jobs[jobId] ?? null) : null;
  });
  const starting = useGenerationStore((state) => Boolean(state.starting[key]));
  const modelBeforeRef = useRef<ProjectDocument | null>(null);
  const promptBeforeRef = useRef<ProjectDocument | null>(null);

  const provider = providers.find((item) => item.id === node.data.providerId) ?? null;
  const inputs = useMemo(() => resolveGeneratorInputs(doc, node.id), [doc, node.id]);
  const promptEdge = doc.edges.find((edge) => edge.kind === 'prompt' && edge.to.nodeId === node.id);
  const promptSource = promptEdge ? getNode(doc, promptEdge.from.nodeId) : undefined;
  const promptNode = promptSource && promptSource.type === 'prompt' ? promptSource : undefined;
  const refEdges = doc.edges.filter((edge) => edge.kind === 'references' && edge.to.nodeId === node.id);
  const connectedIds = new Set(refEdges.map((edge) => edge.from.nodeId));
  const connectable = doc.nodes.filter((item) => (item.type === 'image' || item.type === 'folder-ref') && !connectedIds.has(item.id));
  const active = isGenerationActive(job?.status);
  const sizes = provider?.capabilities.sizes ?? ['1024x1024'];
  const qualities = provider?.capabilities.qualities ?? [];
  const capabilityWarning = inputs.references.length > 0 && provider !== null && !provider.capabilities.supportsEdit;

  const chooseProvider = (providerId: string) => {
    const next = providers.find((item) => item.id === providerId) ?? null;
    updateNodeData(
      node.id,
      'generator',
      (data) => {
        const nextModel = next && next.models.length > 0 && !next.models.includes(data.model) ? (next.models[0] as string) : data.model;
        const nextSizes = next?.capabilities.sizes ?? ['1024x1024'];
        const nextSize = data.params.size && nextSizes.includes(data.params.size) ? data.params.size : (nextSizes[0] ?? '1024x1024');
        return {
          ...data,
          providerId: next?.id ?? null,
          model: next ? nextModel : data.model,
          params: { ...data.params, size: nextSize }
        };
      },
      '切换模型渠道'
    );
  };

  const setParam = (patch: Partial<GeneratorNode['data']['params']>) => {
    updateNodeData(node.id, 'generator', (data) => ({ ...data, params: { ...data.params, ...patch } }), '修改生成参数');
  };

  const nodeLabel = (item: CanvasNode): string => {
    if (item.type === 'image') {
      const origin = t(`node.image.origin.${item.data.origin}` as MessageKey);
      return `${origin} · ${item.data.displayName ?? shortId(item.id, 8)}`;
    }
    if (item.type === 'folder-ref') {
      const folder = useLibraryStore.getState().folders.find((f) => f.id === item.data.folderId);
      return `${folder?.name ?? t('node.folder.needsAuth')} · ${t('node.folder.selectedCount', { count: item.data.selectedPaths.length })}`;
    }
    return item.id;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-gen) 16%, transparent)', color: 'var(--node-gen)' }}>
          <Play className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">{t('node.generator.type')}</div>
          <div className="truncate text-[11px] text-ink3">{shortId(node.id, 12)}</div>
        </div>
      </div>

      <section>
        <SectionTitle>{t('inspector.actions')}</SectionTitle>
        <div className="flex gap-2">
          {active ? (
            <Button variant="secondary" className="flex-1" icon={<Square className="h-3.5 w-3.5" />} onClick={() => job && void useGenerationStore.getState().cancel(job.id)}>
              {t('node.generator.cancel')}
            </Button>
          ) : (
            <Button
              variant="primary"
              className="flex-1"
              icon={starting ? undefined : <Play className="h-3.5 w-3.5" />}
              loading={starting}
              onClick={() => void startForNode(projectId, node.id)}
            >
              {t('node.generator.run')}
            </Button>
          )}
        </div>
        <div className="mt-2">
          <JobStatusBlock projectId={projectId} nodeId={node.id} />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>{t('inspector.provider')}</SectionTitle>
        <Field label={t('inspector.provider')}>
          <Select value={node.data.providerId ?? ''} onChange={(event) => chooseProvider(event.target.value)} aria-label={t('inspector.provider')}>
            <option value="">{t('inspector.providerPlaceholder')}</option>
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.hasKey ? '' : ` · ${t('settings.providers.noKey')}`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('inspector.model')}>
          {provider && provider.models.length > 0 ? (
            <Select value={node.data.model} onChange={(event) => updateNodeData(node.id, 'generator', (data) => ({ ...data, model: event.target.value }), '选择模型')} aria-label={t('inspector.model')}>
              {!provider.models.includes(node.data.model) && node.data.model && <option value={node.data.model}>{node.data.model}（自定义）</option>}
              {provider.models.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </Select>
          ) : (
            <TextInput
              value={node.data.model}
              placeholder={t('inspector.modelPlaceholder')}
              aria-label={t('inspector.model')}
              onFocus={() => {
                modelBeforeRef.current = captureDoc();
              }}
              onChange={(event) => {
                const value = event.target.value;
                updateNodeData(node.id, 'generator', (data) => ({ ...data, model: value }), '修改模型', { history: false });
              }}
              onBlur={() => {
                commitField('修改模型', modelBeforeRef.current);
                modelBeforeRef.current = null;
              }}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('inspector.size')}>
            <Select value={node.data.params.size ?? sizes[0] ?? '1024x1024'} onChange={(event) => setParam({ size: event.target.value })} aria-label={t('inspector.size')}>
              {sizes.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('inspector.count')}>
            <TextInput
              type="number"
              min={1}
              max={provider?.capabilities.maxImagesPerRequest ?? 4}
              value={node.data.params.n ?? 1}
              aria-label={t('inspector.count')}
              onChange={(event) => {
                const max = provider?.capabilities.maxImagesPerRequest ?? 4;
                const value = Math.min(max, Math.max(1, Math.floor(Number(event.target.value) || 1)));
                setParam({ n: value });
              }}
            />
          </Field>
        </div>
        {qualities.length > 0 && (
          <Field label={t('inspector.quality')}>
            <Select value={node.data.params.quality ?? ''} onChange={(event) => setParam({ quality: event.target.value || undefined })} aria-label={t('inspector.quality')}>
              <option value="">{t('inspector.qualityDefault')}</option>
              {qualities.map((quality) => (
                <option key={quality} value={quality}>
                  {quality}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </section>

      <section>
        <SectionTitle>{t('inspector.promptSource')}</SectionTitle>
        {promptNode ? (
          <div className="rounded-xl border border-line bg-panel2/50 p-2.5">
            <div className="flex items-start gap-2">
              <Type className="mt-0.5 h-3.5 w-3.5 flex-none" style={{ color: 'var(--node-prompt)' }} />
              <div className="line-clamp-4 min-w-0 flex-1 text-[12px] leading-snug text-ink">{promptNode.data.text || '—'}</div>
            </div>
            <div className="mt-2 flex justify-end">
              <Button size="sm" variant="ghost" icon={<X className="h-3 w-3" />} onClick={() => promptEdge && removeEdge(promptEdge.id)}>
                {t('inspector.disconnectPrompt')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {node.data.promptMode === 'connected' && <div className="mb-1.5 text-[11px] leading-snug text-ink3">{t('inspector.inlineHint')}</div>}
            <TextArea
              rows={4}
              value={node.data.inlinePrompt}
              placeholder={t('inspector.inlinePlaceholder')}
              aria-label={t('inspector.inlinePrompt')}
              onFocus={() => {
                promptBeforeRef.current = captureDoc();
              }}
              onChange={(event) => {
                const value = event.target.value;
                updateNodeData(node.id, 'generator', (data) => ({ ...data, inlinePrompt: value }), '修改提示词', { history: false });
              }}
              onBlur={() => {
                commitField('修改提示词', promptBeforeRef.current);
                promptBeforeRef.current = null;
              }}
            />
          </>
        )}
      </section>

      <section>
        <SectionTitle>{t('inspector.references')}</SectionTitle>
        <div className="flex flex-col gap-1.5">
          {refEdges.length === 0 && <div className="text-[11.5px] leading-snug text-ink3">{t('inspector.noConnectedRefs')}</div>}
          {refEdges.map((edge) => {
            const source = getNode(doc, edge.from.nodeId);
            if (!source) return null;
            return (
              <div key={edge.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-panel2/50 px-2.5 py-1.5">
                <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink">
                  {source.type === 'folder-ref' ? <FolderInput className="h-3.5 w-3.5 flex-none" style={{ color: 'var(--node-folder)' }} /> : <ImageIcon className="h-3.5 w-3.5 flex-none" style={{ color: 'var(--node-image)' }} />}
                  <span className="truncate">{nodeLabel(source)}</span>
                </span>
                <button type="button" className="flex-none text-[11px] text-ink3 underline-offset-2 hover:text-err hover:underline" onClick={() => removeEdge(edge.id)}>
                  {t('inspector.disconnect')}
                </button>
              </div>
            );
          })}
        </div>
        {inputs.references.length > 0 && !capabilityWarning && (
          <div className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-ink3">
            <Upload className="mt-0.5 h-3 w-3 flex-none" />
            {t('inspector.uploadNotice', { count: inputs.references.length })}
          </div>
        )}
        {capabilityWarning && (
          <div className="mt-2 rounded-lg bg-warnsoft px-2.5 py-2 text-[11.5px] leading-snug text-warn">{t('node.generator.capabilityWarning')}</div>
        )}
        <div className="mt-3">
          <SectionTitle className="mb-1.5 normal-case">{t('inspector.connectable')}</SectionTitle>
          {connectable.length === 0 ? (
            <div className="text-[11.5px] leading-snug text-ink3">{t('inspector.noConnectable')}</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {connectable.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-line px-2.5 py-1.5">
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink2">
                    {item.type === 'folder-ref' ? <FolderInput className="h-3.5 w-3.5 flex-none" style={{ color: 'var(--node-folder)' }} /> : item.type === 'image' ? <ImageIcon className="h-3.5 w-3.5 flex-none" style={{ color: 'var(--node-image)' }} /> : <Type className="h-3.5 w-3.5 flex-none" />}
                    <span className="truncate">{nodeLabel(item)}</span>
                  </span>
                  <Button size="sm" variant="subtle" icon={<Plus className="h-3 w-3" />} onClick={() => connectReference(item.id, node.id)}>
                    {t('inspector.connect')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function PromptInspector({ node }: { node: PromptNode }) {
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const packs = useLibraryStore((state) => state.promptLibrary.packs);
  const beforeRef = useRef<ProjectDocument | null>(null);
  const origin = node.data.origin;
  let sourceLabel = '';
  if (origin?.kind === 'pack' && origin.packId) {
    const pack = packs.find((item) => item.id === origin.packId);
    sourceLabel = `${pack?.name ?? origin.packId}${origin.promptId ? ` / ${origin.promptId}` : ''}`;
  } else if (origin?.kind === 'custom') sourceLabel = t('node.prompt.origin.custom');
  else if (origin?.kind === 'import') sourceLabel = t('node.prompt.origin.import');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-prompt) 16%, transparent)', color: 'var(--node-prompt)' }}>
          <Type className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">{t('inspector.promptNode')}</div>
          <div className="truncate text-[11px] text-ink3">{shortId(node.id, 12)}</div>
        </div>
      </div>
      <Field label={t('inspector.origin')}>
        <div className="rounded-lg bg-panel2/60 px-2.5 py-1.5 text-[12px] text-ink2">{sourceLabel || '—'}</div>
      </Field>
      <Field label={t('inspector.text')}>
        <TextArea
          rows={8}
          value={node.data.text}
          placeholder={t('node.prompt.placeholder')}
          aria-label={t('inspector.text')}
          onFocus={() => {
            beforeRef.current = captureDoc();
          }}
          onChange={(event) => {
            const value = event.target.value;
            updateNodeData(node.id, 'prompt', (data) => ({ ...data, text: value }), '修改提示词', { history: false });
          }}
          onBlur={() => {
            commitField('修改提示词', beforeRef.current);
            beforeRef.current = null;
          }}
        />
      </Field>
      <div className="text-[11px] leading-relaxed text-ink3">{t('inspector.shortcutsHint')}</div>
    </div>
  );
}

function FolderInspector({ node }: { node: FolderRefNode }) {
  const folders = useLibraryStore((state) => state.folders);
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const toast = useUiStore((state) => state.toast);
  const folder = folders.find((item) => item.id === node.data.folderId);

  const rebind = (folderId: string) => {
    if (!folderId) return;
    updateNodeData(node.id, 'folder-ref', () => ({ folderId, selectedPaths: [], recursive: false }), '更换文件夹');
  };

  const toggleRecursive = async (checked: boolean) => {
    if (!folder) return;
    try {
      const updated = await api.foldersUpdate({ folderId: folder.id, recursive: checked });
      updateNodeData(node.id, 'folder-ref', (data) => ({ ...data, recursive: checked }), '切换包含子文件夹');
      useLibraryStore.getState().setFolders(useLibraryStore.getState().folders.map((item) => (item.id === updated.id ? updated : item)));
      useLibraryStore.getState().handleFolderChanged({ folderId: folder.id, added: 0, updated: 0, removed: 0, reason: 'manual' });
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-folder) 16%, transparent)', color: 'var(--node-folder)' }}>
          <FolderInput className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">{t('node.folder.type')}</div>
          <div className="truncate text-[11px] text-ink3">{folder?.name ?? t('node.folder.needsAuth')}</div>
        </div>
      </div>
      {!folder && <div className="rounded-lg bg-warnsoft px-2.5 py-2 text-[11.5px] leading-snug text-warn">{t('inspector.missingFolder')}</div>}
      <Field label={t('inspector.changeFolder')}>
        <Select value={folder?.id ?? ''} onChange={(event) => rebind(event.target.value)} aria-label={t('inspector.changeFolder')}>
          <option value="">{t('inspector.folderPlaceholder')}</option>
          {folders.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.status === 'unavailable' ? ` · ${t('folders.unavailable')}` : ''}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('inspector.selectedPaths')}>
        <div className="rounded-lg bg-panel2/60 px-2.5 py-2 text-[12px] text-ink2">
          <div className="font-medium text-ink">{t('inspector.selectedCount', { count: node.data.selectedPaths.length })}</div>
          {node.data.selectedPaths.length > 0 && (
            <ul className="thin-scroll mt-1.5 max-h-40 space-y-0.5 overflow-y-auto text-[11px] text-ink3">
              {node.data.selectedPaths.slice(0, 100).map((path) => (
                <li key={path} className="truncate" title={path}>
                  {path}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Field>
      {folder && (
        <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-ink2">
          <input type="checkbox" className="mt-0.5" checked={folder.recursive} onChange={(event) => void toggleRecursive(event.target.checked)} />
          <span>
            <span className="block font-medium text-ink">{t('inspector.recursive')}</span>
            <span className="block text-[11px] leading-snug text-ink3">{t('inspector.recursiveHint')}</span>
          </span>
        </label>
      )}
      {folder && folder.status !== 'unavailable' && (
        <Button
          variant="secondary"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => {
            void api
              .foldersRescan(folder.id)
              .then(() => useLibraryStore.getState().handleFolderChanged({ folderId: folder.id, added: 0, updated: 0, removed: 0, reason: 'manual' }))
              .catch((error) => toast(errorMessage(error), 'error'));
          }}
        >
          {t('folders.rescan')}
        </Button>
      )}
    </div>
  );
}

function ImageInspector({ node, projectId }: { node: ImageNode; projectId: string }) {
  const switchVersion = useWorkspaceStore((state) => state.switchVersion);
  const { edit, pull, busy } = usePhotoCraftActions();
  const session = useSessionForNode(node.id, node.data.editSessionId ?? null);
  const busyKind = busy[node.id] ?? null;
  const ref = resolveImageRef(node);
  const assetIds = imageNodeAssetIds(node);
  const totalVersions = 1 + node.data.versions.length;
  const current = node.data.currentVersion;
  const originLabel = t(`node.image.origin.${node.data.origin}` as MessageKey);

  const versionEntries = imageVersionList(node);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-image) 16%, transparent)', color: 'var(--node-image)' }}>
          <ImageIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">{originLabel}</div>
          <div className="truncate text-[11px] text-ink3">{node.data.displayName ?? shortId(node.id, 12)}</div>
        </div>
      </div>

      <section>
        <SectionTitle>{t('inspector.actions')}</SectionTitle>
        <div className="flex flex-col gap-1.5">
          <Button variant="primary" icon={busyKind === 'edit' ? undefined : <Paintbrush className="h-3.5 w-3.5" />} loading={busyKind === 'edit'} disabled={busyKind !== null} onClick={() => void edit(node)}>
            {t('inspector.editInPhotoCraft')}
          </Button>
          {session && (
            <Button variant="secondary" icon={busyKind === 'pull' ? undefined : <CloudDownload className="h-3.5 w-3.5" />} loading={busyKind === 'pull'} disabled={busyKind !== null} onClick={() => void pull(node)}>
              {t('inspector.pullLatest')}
            </Button>
          )}
          <div className="grid grid-cols-3 gap-1.5">
            <Button size="sm" variant="secondary" icon={<Download className="h-3 w-3" />} onClick={() => void saveImageNodeAs(node)}>
              {t('inspector.saveAs')}
            </Button>
            <Button size="sm" variant="secondary" icon={<Copy className="h-3 w-3" />} onClick={() => duplicateImageNode(node.id)}>
              {t('inspector.copyNode')}
            </Button>
            <Button size="sm" variant="secondary" icon={<Trash2 className="h-3 w-3" />} onClick={() => deleteImageNode(node.id)}>
              {t('inspector.deleteNode')}
            </Button>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-line bg-panel2/50 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-ink">{t('inspector.photoCraftSection')}</span>
          {session ? (
            <Badge tone={session.mode === 'managed' ? 'accent' : 'warn'}>{session.mode === 'managed' ? '受管实例' : '直接打开'}</Badge>
          ) : (
            <Badge tone="neutral">{t('common.none')}</Badge>
          )}
        </div>
        {session ? (
          <div className="space-y-1 text-[11.5px] leading-snug text-ink2">
            <div>{session.mode === 'managed' ? t('inspector.sessionMode.managed') : t('inspector.sessionMode.degraded')}</div>
            <div className="text-ink3">
              {t('inspector.sessionStatus')}：{session.status === 'editing' ? t('node.image.editingInPhotoCraft') : session.status === 'degraded' ? '直接打开（降级）' : session.status === 'error' ? t('status.failed') : t('common.done')} · {session.lastVersion} 个版本
            </div>
            {session.lastError && <div className="break-words text-err">{session.lastError}</div>}
          </div>
        ) : (
          <div className="text-[11.5px] leading-snug text-ink3">{t('inspector.noSession')}</div>
        )}
      </section>

      <section>
        <SectionTitle>{t('inspector.versions')}</SectionTitle>
        <div className="flex flex-col gap-1">
          {versionEntries.map((entry) => {
            const disabled = entry.assetId === null;
            const active = entry.index === current;
            return (
              <button
                key={entry.index}
                type="button"
                disabled={disabled}
                onClick={() => switchVersion(node.id, entry.index)}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-colors disabled:opacity-50',
                  active ? 'border-accent bg-accentsoft text-ink' : 'border-line bg-panel text-ink2 hover:bg-panel2'
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{entry.label}</span>
                  {entry.time && <span className="block text-[10.5px] text-ink3">{entry.time}</span>}
                </span>
                {active && <Badge tone="accent">{t('inspector.currentVersion')}</Badge>}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 text-[11px] leading-snug text-ink3">{t('inspector.versionsHint')}</div>
      </section>

      <section className="flex flex-col gap-2">
        <SectionTitle>{t('inspector.statusLabel')}</SectionTitle>
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px]">
          <span className="text-ink3">{t('inspector.displayName')}</span>
          <span className="truncate text-ink2">{node.data.displayName ?? '—'}</span>
          <span className="text-ink3">{t('inspector.naturalSize')}</span>
          <span className="text-ink2">{node.data.naturalWidth && node.data.naturalHeight ? `${node.data.naturalWidth} × ${node.data.naturalHeight}` : '—'}</span>
          <span className="text-ink3">版本</span>
          <span className="text-ink2">
            {current + 1} / {totalVersions}
          </span>
          <span className="text-ink3">{t('inspector.assetId')}</span>
          <span className="font-mono text-[10.5px] break-all text-ink3">{ref?.kind === 'asset' ? ref.assetId : ref?.kind === 'folder' ? `${ref.folderId}/${ref.relPath}` : '—'}</span>
          {assetIds.length > 0 && (
            <>
              <span className="text-ink3">素材数</span>
              <span className="text-ink2">{assetIds.length}</span>
            </>
          )}
        </div>
        <div className="text-[10.5px] break-all text-ink3">项目：{shortId(projectId, 14)}</div>
      </section>
    </div>
  );
}

function ProjectInspector() {
  const current = useWorkspaceStore((state) => state.current);
  const doc = useWorkspaceStore((state) => state.doc);
  const exportPackage = useWorkspaceStore((state) => state.exportPackage);
  const toast = useUiStore((state) => state.toast);
  const [backingUp, setBackingUp] = useState(false);
  if (!current || !doc) return null;
  const backupNow = async () => {
    setBackingUp(true);
    try {
      await api.projectsBackupNow(current.id);
      toast(t('dialog.backupCreated'), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBackingUp(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="text-[11px] font-medium text-ink3">{t('inspector.projectName')}</div>
        <div className="mt-0.5 text-[15px] font-semibold break-words text-ink">{doc.name}</div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-line bg-panel2/50 p-2.5">
          <div className="text-[10.5px] text-ink3">{t('inspector.projectNodes')}</div>
          <div className="mt-0.5 text-[14px] font-semibold text-ink">
            {doc.nodes.length} / {doc.edges.length}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel2/50 p-2.5">
          <div className="text-[10.5px] text-ink3">{t('inspector.projectUpdated')}</div>
          <div className="mt-0.5 text-[12px] font-medium text-ink">{formatTime(current.updatedAt)}</div>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Button variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} loading={backingUp} onClick={() => void backupNow()}>
          {t('inspector.createBackup')}
        </Button>
        <Button variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => window.dispatchEvent(new CustomEvent('canvas:open-backups'))}>
          {t('inspector.backups')}
        </Button>
        <Button variant="secondary" icon={<Download className="h-3.5 w-3.5" />} onClick={() => void exportPackage()}>
          {t('inspector.exportPackage')}
        </Button>
      </div>
      <div className="rounded-xl border border-line bg-panel2/40 p-3">
        <div className="mb-1.5 text-[11.5px] font-medium text-ink2">{t('inspector.noSelectionTitle')}</div>
        <div className="text-[11px] leading-relaxed text-ink3">{t('inspector.noSelectionHint')}</div>
      </div>
      <div className="rounded-xl border border-line bg-panel2/40 p-3">
        <div className="mb-1.5 text-[11.5px] font-medium text-ink2">{t('inspector.shortcuts')}</div>
        <div className="text-[11px] leading-relaxed text-ink3">{t('inspector.shortcutsHint')}</div>
      </div>
    </div>
  );
}

/** 右侧检查器：随选中对象变化，没有选中时显示项目信息。 */
export function Inspector() {
  const doc = useWorkspaceStore((state) => state.doc);
  const current = useWorkspaceStore((state) => state.current);
  const selectedNodeIds = useWorkspaceStore((state) => state.selectedNodeIds);
  const selectedEdgeIds = useWorkspaceStore((state) => state.selectedEdgeIds);

  const width = useUiStore((state) => state.inspectorWidth);
  const setWidth = useUiStore((state) => state.setInspectorWidth);

  const node = doc && selectedNodeIds.length === 1 ? doc.nodes.find((item) => item.id === selectedNodeIds[0]) : undefined;
  const multiLabel = selectedNodeIds.length > 1 ? `已选中 ${selectedNodeIds.length} 个节点` : selectedEdgeIds.length > 0 ? `已选中 ${selectedEdgeIds.length} 条连线` : null;

  return (
    <>
    <ResizeHandle
      side="right"
      width={width}
      min={PANEL_WIDTH_LIMITS.inspector.min}
      max={PANEL_WIDTH_LIMITS.inspector.max}
      defaultWidth={PANEL_WIDTH_LIMITS.inspector.default}
      label={t('layout.resizeInspector')}
      onChange={setWidth}
      onCommit={() => {
        void useLibraryStore.getState().updateConfig({ inspectorWidth: useUiStore.getState().inspectorWidth });
      }}
    />
    <aside style={{ width }} className="flex h-full min-w-0 flex-none flex-col border-l border-line bg-panel" aria-label={t('inspector.title')}>
      <div className="flex h-11 flex-none items-center justify-between border-b border-line px-3">
        <span className="text-[12px] font-semibold tracking-wide text-ink2">{t('inspector.title')}</span>
        <span className="text-[11px] text-ink3">{node ? '' : multiLabel ?? ''}</span>
      </div>
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-3">
        {!doc || !current ? null : node?.type === 'generator' ? (
          <GeneratorInspector node={node} doc={doc} projectId={current.id} />
        ) : node?.type === 'prompt' ? (
          <PromptInspector node={node} />
        ) : node?.type === 'folder-ref' ? (
          <FolderInspector node={node} />
        ) : node?.type === 'image' ? (
          <ImageInspector node={node} projectId={current.id} />
        ) : (
          <ProjectInspector />
        )}
      </div>
    </aside>
    </>
  );
}

// 保留引用：详情信息使用
void formatBytes;
void Link2;
void Unlink;
