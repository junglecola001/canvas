import { memo, useMemo } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle, Link2, Play, RotateCcw, Sparkles, Square } from 'lucide-react';
import { resolveGeneratorInputs, type GeneratorNode } from '@canvas/canvas-core';
import { t } from '../../../i18n';
import { Badge, Button, Spinner } from '../../../components/primitives';
import { isGenerationActive, nodeJobKey, useGenerationStore } from '../../../stores/generation';
import { useLibraryStore } from '../../../stores/library';
import { useWorkspaceStore } from '../../../stores/workspace';
import type { CanvasRFNode } from './types';

/** 生成节点：配置模型/参数，显示任务状态，作为输入（提示词 + 参考图）与结果节点的枢纽。 */
export const GeneratorNodeView = memo(function GeneratorNodeView({ id, data, selected }: NodeProps<CanvasRFNode>) {
  const node = data.doc as GeneratorNode;
  const doc = useWorkspaceStore((state) => state.doc);
  const projectId = useWorkspaceStore((state) => state.current?.id ?? null);
  const resizeNode = useWorkspaceStore((state) => state.resizeNode);
  const providers = useLibraryStore((state) => state.providers);
  const key = projectId ? nodeJobKey(projectId, id) : '';
  const job = useGenerationStore((state) => {
    const jobId = key ? state.byNode[key] : undefined;
    return jobId ? (state.jobs[jobId] ?? null) : null;
  });
  const starting = useGenerationStore((state) => (key ? Boolean(state.starting[key]) : false));
  const startForNode = useGenerationStore((state) => state.startForNode);
  const cancelJob = useGenerationStore((state) => state.cancel);
  const retryJob = useGenerationStore((state) => state.retry);

  const inputs = useMemo(() => (doc ? resolveGeneratorInputs(doc, id) : null), [doc, id]);
  const provider = providers.find((item) => item.id === node.data.providerId) ?? null;
  const references = inputs?.references ?? [];
  const refsCount = references.length;
  const prompt = inputs?.prompt ?? '';
  const connected = inputs?.promptSource === 'connected';
  const capabilityWarning = refsCount > 0 && provider !== null && !provider.capabilities.supportsEdit;

  let problem: string | null = null;
  if (!node.data.providerId) problem = t('node.generator.noProvider');
  else if (!node.data.model.trim()) problem = t('node.generator.noModel');
  else if (inputs?.issues.includes('missing_references')) problem = t('node.generator.emptyReferences');
  else if (!prompt) problem = t('node.generator.missingPrompt');
  else if (capabilityWarning) problem = t('node.generator.capabilityWarning');

  const active = isGenerationActive(job?.status);
  const canRun = !active && !starting && problem === null;
  const errorText = job && (job.status === 'failed' || job.status === 'interrupted') ? job.error?.message : null;
  const statusLabel = job ? t(`status.${job.status}`) : null;

  const run = () => {
    if (projectId) void startForNode(projectId, id);
  };

  return (
    <>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={280}
        minHeight={200}
        onResizeEnd={(_event, params) => resizeNode(id, params.width, params.height)}
      />
      <div className={active ? 'node-card is-running' : 'node-card'} data-node-type="generator">
        <div className="node-header">
          <span className="node-type-dot" style={{ background: 'var(--node-gen)' }} />
          <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--node-gen)' }} />
          <span>{t('node.generator.type')}</span>
          {job && (
            <Badge
              tone={job.status === 'succeeded' ? 'ok' : job.status === 'failed' ? 'err' : active ? 'warn' : job.status === 'interrupted' ? 'warn' : 'neutral'}
              className="ml-auto flex-none"
            >
              {active && <Spinner size={10} />}
              {statusLabel}
            </Badge>
          )}
        </div>

        <div className="node-action-bar">
          {active ? (
            <button
              type="button"
              className="node-icon-btn danger nodrag"
              title={t('node.generator.cancel')}
              aria-label={t('node.generator.cancel')}
              onClick={(event) => {
                event.stopPropagation();
                if (job) void cancelJob(job.id);
              }}
            >
              <Square className="h-3 w-3" />
            </button>
          ) : (
            <button
              type="button"
              className="node-icon-btn nodrag"
              title={t('node.generator.run')}
              aria-label={t('node.generator.run')}
              disabled={!canRun}
              onClick={(event) => {
                event.stopPropagation();
                run();
              }}
            >
              {starting ? <Spinner size={13} /> : <Play className="h-3.5 w-3.5" />}
            </button>
          )}
          {job && ['failed', 'canceled', 'interrupted'].includes(job.status) && (
            <button
              type="button"
              className="node-icon-btn nodrag"
              title={t('node.generator.retry')}
              aria-label={t('node.generator.retry')}
              onClick={(event) => {
                event.stopPropagation();
                void retryJob(job.id);
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2">
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-line bg-panel2/60 px-2.5 py-2">
            <div className="mb-1 flex items-center gap-1 text-[10.5px] font-medium text-ink3">
              {connected && <Link2 className="h-3 w-3" />}
              <span>{t('node.generator.promptLabel')}</span>
            </div>
            {prompt ? (
              <div className="line-clamp-4 text-[12.5px] leading-relaxed text-ink">{prompt}</div>
            ) : (
              <div className="text-[12px] leading-relaxed text-ink3">
                {node.data.promptMode === 'inline' && node.data.inlinePrompt.trim() ? node.data.inlinePrompt : t('node.generator.inlinePrompt')}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={provider ? 'neutral' : 'warn'}>{provider?.name ?? t('node.generator.noProvider')}</Badge>
            {node.data.model.trim() && <Badge tone="neutral">{node.data.model}</Badge>}
            {node.data.params.size && <Badge tone="neutral">{node.data.params.size}</Badge>}
            {node.data.params.n && node.data.params.n > 1 && <Badge tone="neutral">×{node.data.params.n}</Badge>}
            <Badge tone={refsCount > 0 ? 'accent' : 'neutral'}>{refsCount > 0 ? t('node.generator.refsCount', { count: refsCount }) : t('node.generator.noRefs')}</Badge>
          </div>

          {active && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-panel2">
              <div className="pulse h-full w-2/3 rounded-full bg-[var(--warn)]" />
            </div>
          )}

          {errorText && (
            <div className="flex items-start gap-1.5 rounded-lg bg-errsoft px-2 py-1.5 text-[11.5px] leading-snug text-err">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
              <span className="line-clamp-3 min-w-0">{errorText}</span>
            </div>
          )}
          {!errorText && problem && !active && (
            <div className="flex items-start gap-1.5 text-[11.5px] leading-snug text-warn">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
              <span>{problem}</span>
            </div>
          )}
        </div>

        <div className="flex flex-none items-center justify-between gap-2 border-t border-line px-2.5 py-2">
          {active ? (
            <>
              <span className="truncate text-[11px] text-ink3">
                {job?.providerName} · {job?.model}
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Square className="h-3 w-3" />}
                onClick={(event) => {
                  event.stopPropagation();
                  if (job) void cancelJob(job.id);
                }}
              >
                {t('node.generator.cancel')}
              </Button>
            </>
          ) : job && ['failed', 'canceled', 'interrupted'].includes(job.status) ? (
            <>
              <span className="truncate text-[11px] text-ink3">
                {job.providerName} · {job.model}
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<RotateCcw className="h-3 w-3" />}
                onClick={(event) => {
                  event.stopPropagation();
                  void retryJob(job.id);
                }}
              >
                {t('node.generator.retry')}
              </Button>
            </>
          ) : job?.status === 'succeeded' ? (
            <>
              <span className="truncate text-[11px] text-ink3">
                {job.providerName} · {job.model}
              </span>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="h-3 w-3" />}
                title={t('node.generator.rerun')}
                onClick={(event) => {
                  event.stopPropagation();
                  void retryJob(job.id);
                }}
              >
                {t('node.generator.rerun')}
              </Button>
            </>
          ) : (
            <>
              <span className="truncate text-[11px] text-ink3">{problem ?? t('node.generator.viewInInspector')}</span>
              <Button
                size="sm"
                variant="primary"
                icon={starting ? undefined : <Play className="h-3 w-3" />}
                loading={starting}
                disabled={!canRun}
                onClick={(event) => {
                  event.stopPropagation();
                  run();
                }}
              >
                {t('node.generator.run')}
              </Button>
            </>
          )}
        </div>

        <Handle type="target" position={Position.Left} id="prompt" style={{ top: '30%', borderColor: 'var(--node-prompt)' }} />
        <Handle type="target" position={Position.Left} id="references" style={{ top: '64%', borderColor: 'var(--node-folder)' }} />
        <Handle type="source" position={Position.Right} id="result" style={{ borderColor: 'var(--node-gen)' }} />
      </div>
    </>
  );
});
