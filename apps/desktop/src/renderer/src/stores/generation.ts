import { create } from 'zustand';
import { getNode, resolveGeneratorInputs } from '@canvas/canvas-core';
import type { GenerationJob } from '../../../shared/api';
import { api, errorMessage } from '../lib/ipc';
import { t } from '../i18n';
import { useLibraryStore } from './library';
import { useUiStore } from './ui';
import { useWorkspaceStore } from './workspace';

export const ACTIVE_GENERATION_STATUSES: GenerationJob['status'][] = ['queued', 'preparing', 'submitting', 'running', 'downloading'];

export function isGenerationActive(status: GenerationJob['status'] | undefined): boolean {
  return Boolean(status && ACTIVE_GENERATION_STATUSES.includes(status));
}

export function nodeJobKey(projectId: string, nodeId: string): string {
  return `${projectId}:${nodeId}`;
}

interface GenerationState {
  jobs: Record<string, GenerationJob>;
  /** 每个生成节点最近一次任务 id：key = `${projectId}:${nodeId}` */
  byNode: Record<string, string>;
  starting: Record<string, boolean>;
  upsert: (job: GenerationJob) => void;
  hydrate: (projectId: string) => Promise<void>;
  startForNode: (projectId: string, nodeId: string) => Promise<boolean>;
  cancel: (jobId: string) => Promise<void>;
  retry: (jobId: string) => Promise<void>;
  latestForNode: (projectId: string, nodeId: string) => GenerationJob | null;
}

export const useGenerationStore = create<GenerationState>((set, get) => ({
  jobs: {},
  byNode: {},
  starting: {},

  upsert: (job) =>
    set((state) => {
      const existing = state.jobs[job.id];
      // 乱序事件保护：终态不会被非终态覆盖，后创建的任务不会被旧任务覆盖
      if (existing && existing.createdAt === job.createdAt) {
        const terminal = ['succeeded', 'failed', 'canceled', 'interrupted'].includes(existing.status);
        const incomingActive = isGenerationActive(job.status);
        if (terminal && incomingActive) return state;
      }
      const jobs = { ...state.jobs, [job.id]: job };
      const key = nodeJobKey(job.projectId, job.nodeId);
      const currentId = state.byNode[key];
      const current = currentId ? state.jobs[currentId] : undefined;
      const shouldReplace = !current || current.id === job.id || current.createdAt <= job.createdAt;
      return { jobs, byNode: shouldReplace ? { ...state.byNode, [key]: job.id } : state.byNode };
    }),

  hydrate: async (projectId) => {
    try {
      const jobs = await api.generationList({ projectId, limit: 100 });
      // 按时间升序 upsert，保证 byNode 指向最新任务
      for (const job of [...jobs].reverse()) get().upsert(job);
    } catch {
      // 忽略历史加载失败
    }
  },

  latestForNode: (projectId, nodeId) => {
    const state = get();
    const id = state.byNode[nodeJobKey(projectId, nodeId)];
    return id ? (state.jobs[id] ?? null) : null;
  },

  startForNode: async (projectId, nodeId) => {
    const workspace = useWorkspaceStore.getState();
    const doc = workspace.doc;
    const current = workspace.current;
    if (!doc || !current || current.id !== projectId) return false;
    const node = getNode(doc, nodeId);
    if (!node || node.type !== 'generator') return false;
    const key = nodeJobKey(projectId, nodeId);
    if (get().starting[key]) return false;
    const activeJob = get().latestForNode(projectId, nodeId);
    if (activeJob && isGenerationActive(activeJob.status)) return false;

    const toast = useUiStore.getState().toast;
    const providerId = node.data.providerId;
    if (!providerId) {
      toast(t('generation.noProvider'), 'warning');
      return false;
    }
    const model = node.data.model.trim();
    if (!model) {
      toast(t('generation.noModel'), 'warning');
      return false;
    }
    const inputs = resolveGeneratorInputs(doc, nodeId);
    if (inputs.issues.includes('missing_references')) {
      toast(t('generation.emptyFolderRefs'), 'warning');
      return false;
    }
    if (!inputs.prompt) {
      toast(t('generation.missingPrompt'), 'warning');
      return false;
    }

    set((state) => ({ starting: { ...state.starting, [key]: true } }));
    try {
      // 提交前先落盘，保证后端与文档状态一致
      await workspace.flush();
      const library = useLibraryStore.getState();
      const provider = library.providers.find((item) => item.id === providerId);
      const params: GenerationJob['params'] = {};
      if (node.data.params.size) params.size = node.data.params.size;
      if (node.data.params.n) params.n = node.data.params.n;
      if (node.data.params.quality) params.quality = node.data.params.quality;
      const result = await api.generationStart({
        projectId,
        nodeId,
        providerId,
        model,
        prompt: inputs.prompt,
        params,
        references: inputs.references
      });
      get().upsert(result.job);
      toast(t('generation.started'), 'info');
      // 记住上次使用的参数，供下一个生成节点沿用
      void library.updateConfig({
        lastGeneration: {
          providerId,
          model,
          size: params.size ?? provider?.capabilities.sizes[0] ?? '1024x1024',
          n: params.n ?? 1
        }
      });
      return true;
    } catch (error) {
      toast(errorMessage(error), 'error');
      return false;
    } finally {
      set((state) => {
        const next = { ...state.starting };
        delete next[key];
        return { starting: next };
      });
    }
  },

  cancel: async (jobId) => {
    try {
      const job = await api.generationCancel(jobId);
      get().upsert(job);
    } catch (error) {
      useUiStore.getState().toast(errorMessage(error), 'error');
    }
  },

  retry: async (jobId) => {
    try {
      const job = await api.generationRetry(jobId);
      get().upsert(job);
    } catch (error) {
      useUiStore.getState().toast(errorMessage(error), 'error');
    }
  }
}));

/** 删除生成节点时尽量取消其进行中的任务。 */
export function cancelJobsForNodes(projectId: string, nodeIds: string[]): void {
  const state = useGenerationStore.getState();
  for (const nodeId of nodeIds) {
    const job = state.latestForNode(projectId, nodeId);
    if (job && isGenerationActive(job.status)) {
      void state.cancel(job.id);
    }
  }
}
