import { create } from 'zustand';
import {
  addImageVersion,
  addNode,
  addNodesAndEdges,
  appendEdge,
  buildEditEdge,
  buildPromptEdge,
  buildResultEdge,
  connectEdge,
  disconnectEdge,
  duplicateElements,
  findFreePosition,
  getNode,
  History,
  imageNodeSize,
  NODE_DEFAULT_SIZES,
  removeElements,
  resizeNode as resizeNodePure,
  resolveImageRef,
  setCurrentVersion,
  setViewport as setViewportPure,
  updateNodeData as updateNodeDataPure,
  newNodeId,
  newEdgeId,
  type CanvasEdge,
  type CanvasNode,
  type FolderRefNode,
  type ImageNode,
  type ImageVersion,
  type ProjectDocument,
  type PromptOrigin,
  type Viewport
} from '@canvas/canvas-core';
import type {
  AssetRecord,
  FolderEntry,
  GenerationJob,
  PhotoCraftSession,
  PhotoCraftVersionEvent,
  ProjectRecord,
  ProjectSummary
} from '../../../shared/api';
import { t } from '../i18n';
import { api, errorMessage } from '../lib/ipc';
import { getCanvasController, getCanvasInsertionPoint } from '../features/canvas/canvasController';
import { useLibraryStore } from './library';
import { useUiStore } from './ui';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

interface ClipboardData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

interface WorkspaceState {
  ready: boolean;
  projects: ProjectSummary[];
  current: ProjectRecord | null;
  doc: ProjectDocument | null;
  dirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  historyVersion: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  selectedNodeIds: string[];
  selectedEdgeIds: string[];
  clipboard: ClipboardData | null;

  init: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  openProject: (id: string) => Promise<void>;
  closeProject: () => Promise<void>;
  createProject: (name: string) => Promise<void>;
  renameProject: (name: string) => Promise<void>;
  deleteProject: (id: string, deleteExclusive?: boolean) => Promise<void>;
  restoreBackup: (backupId: number) => Promise<void>;
  exportPackage: () => Promise<void>;
  importPackage: () => Promise<void>;
  flush: (reason?: 'autosave' | 'manual' | 'flush' | 'generation' | 'photocraft' | 'system') => Promise<void>;

  apply: (label: string, next: ProjectDocument, opts?: { history?: boolean }) => void;
  commitSnapshot: (label: string, before: ProjectDocument | null) => void;
  setLive: (next: ProjectDocument) => void;
  setPositions: (positions: Record<string, { x: number; y: number }>) => void;
  setDocViewport: (viewport: Viewport) => void;
  undo: () => void;
  redo: () => void;

  setSelection: (nodeIds: string[], edgeIds: string[]) => void;
  selectNode: (id: string | null) => void;
  selectAll: () => void;
  copySelected: () => void;
  cutSelected: () => void;
  paste: () => void;
  duplicateSelected: () => void;
  deleteSelected: () => void;

  addPromptNode: (text: string, origin?: PromptOrigin) => string | null;
  addPromptWithGenerator: (text: string, origin?: PromptOrigin) => string | null;
  addGeneratorNode: () => string | null;
  addFolderRefNode: (folderId: string) => string | null;
  addImageNodeFromFolderEntry: (folderId: string, entry: FolderEntry) => string | null;
  addImageNodesFromAssets: (assets: AssetRecord[]) => string[];
  connect: (conn: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }) => boolean;
  connectReference: (sourceNodeId: string, generatorNodeId: string) => boolean;
  connectPrompt: (promptNodeId: string, generatorNodeId: string) => boolean;
  removeEdge: (edgeId: string) => void;
  resizeNode: (nodeId: string, width: number, height: number) => void;
  updateNodeData: <K extends CanvasNode['type']>(
    nodeId: string,
    type: K,
    updater: (data: Extract<CanvasNode, { type: K }>['data']) => Extract<CanvasNode, { type: K }>['data'],
    label: string,
    opts?: { history?: boolean }
  ) => void;
  switchVersion: (nodeId: string, versionIndex: number) => void;

  applyPhotoCraftVersion: (event: PhotoCraftVersionEvent) => void;
  reconcileSessions: (sessions: PhotoCraftSession[]) => void;
  applyGenerationResult: (job: GenerationJob) => void;
}

const history = new History<ProjectDocument>(100);
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let pasteCount = 0;
const processedJobs = new Set<string>();

function historyMeta(): Pick<WorkspaceState, 'canUndo' | 'canRedo' | 'undoLabel' | 'redoLabel'> {
  return { canUndo: history.canUndo, canRedo: history.canRedo, undoLabel: history.undoLabel, redoLabel: history.redoLabel };
}

function centerFor(width: number, height: number): { x: number; y: number } {
  const center = getCanvasInsertionPoint();
  return { x: Math.round(center.x - width / 2), y: Math.round(center.y - height / 2) };
}

/** 新节点加入后把视口平移到包含它们的位置，避免节点落在可视区域之外。 */
function focusNewNodes(ids: string[]): void {
  if (ids.length === 0) return;
  const run = (): void => {
    try {
      getCanvasController()?.focusNodes(ids);
    } catch {
      // 忽略：画布可能尚未挂载或已卸载
    }
  };
  setTimeout(run, 60);
}

function defaultGeneratorSettings(): { providerId: string | null; model: string; size: string; n: number } {
  const library = useLibraryStore.getState();
  const last = library.config?.lastGeneration;
  const providers = library.providers;
  const lastProvider = last?.providerId ? providers.find((item) => item.id === last.providerId) : undefined;
  const provider = lastProvider ?? providers[0] ?? null;
  const model = last?.model?.trim() ? last.model.trim() : (provider?.models[0] ?? '');
  return {
    providerId: provider?.id ?? null,
    model,
    size: last?.size ?? provider?.capabilities.sizes[0] ?? '1024x1024',
    n: last?.n ?? 1
  };
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const scheduleSave = (): void => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void get().flush('autosave');
    }, 800);
  };

  const doSave = async (reason: string): Promise<void> => {
    const state = get();
    const current = state.current;
    const doc = state.doc;
    if (!current || !doc) return;
    if (!state.dirty && state.saveState === 'saved') return;
    const projectId = current.id;
    const baseRevision = current.revision;
    const docToSave = doc;
    set({ saveState: 'saving', saveError: null });
    try {
      const result = await api.projectsSave({ id: projectId, document: docToSave, baseRevision, reason: reason as 'autosave' });
      const now = get();
      if (!now.current || now.current.id !== projectId) return;
      const stillSameDoc = now.doc === docToSave;
      set({
        current: { ...now.current, name: docToSave.name, revision: result.revision, updatedAt: result.updatedAt },
        dirty: !stillSameDoc,
        saveState: stillSameDoc ? 'saved' : 'dirty',
        saveError: null,
        historyVersion: now.historyVersion + 1
      });
      void get().refreshProjects();
      if (!stillSameDoc) scheduleSave();
    } catch (error) {
      const now = get();
      if (!now.current || now.current.id !== projectId) return;
      set({ saveState: 'error', saveError: errorMessage(error), dirty: true });
    }
  };

  const apply = (label: string, next: ProjectDocument, opts?: { history?: boolean }): void => {
    const state = get();
    const prev = state.doc;
    if (!prev || !state.current) return;
    if (next === prev) return;
    if (opts?.history !== false) history.commit(label, prev, next);
    set({ doc: next, dirty: true, saveState: 'dirty', historyVersion: state.historyVersion + 1, ...historyMeta() });
    scheduleSave();
  };

  const makeGeneratorNodeData = (inline: boolean): Extract<CanvasNode, { type: 'generator' }>['data'] => {
    const defaults = defaultGeneratorSettings();
    return {
      promptMode: inline ? 'inline' : 'connected',
      inlinePrompt: '',
      providerId: defaults.providerId,
      model: defaults.model,
      params: { size: defaults.size, n: defaults.n }
    };
  };

  return {
    ready: false,
    projects: [],
    current: null,
    doc: null,
    dirty: false,
    saveState: 'saved',
    saveError: null,
    historyVersion: 0,
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
    selectedNodeIds: [],
    selectedEdgeIds: [],
    clipboard: null,

    init: async () => {
      try {
        const projects = await api.projectsList();
        set({ projects });
        const library = useLibraryStore.getState();
        await library.bootstrap();
        const config = useLibraryStore.getState().config;
        if (config?.theme) useUiStore.getState().setThemeMode(config.theme);
        if (config) {
          useUiStore.getState().hydrateLayout({
            leftPanelWidth: config.leftPanelWidth,
            inspectorWidth: config.inspectorWidth
          });
        }
        if (config?.lastProjectId && projects.some((project) => project.id === config.lastProjectId)) {
          try {
            await get().openProject(config.lastProjectId);
          } catch {
            // 最近项目打不开时停留在项目列表
          }
        }
      } catch (error) {
        useUiStore.getState().toast(errorMessage(error), 'error');
      } finally {
        set({ ready: true });
      }
    },

    refreshProjects: async () => {
      try {
        set({ projects: await api.projectsList() });
      } catch {
        // 忽略列表刷新失败
      }
    },

    openProject: async (id) => {
      await get().flush('flush');
      const record = await api.projectsGet(id);
      history.clear();
      pasteCount = 0;
      const state = get();
      set({
        current: record,
        doc: record.document,
        dirty: false,
        saveState: 'saved',
        saveError: null,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        historyVersion: state.historyVersion + 1,
        ...historyMeta()
      });
      void useLibraryStore.getState().updateConfig({ lastProjectId: id });
      void import('./generation').then(({ useGenerationStore }) => useGenerationStore.getState().hydrate(id));
      const sessions = await useLibraryStore.getState().loadSessions(id);
      get().reconcileSessions(sessions);
    },

    closeProject: async () => {
      await get().flush('flush');
      history.clear();
      pasteCount = 0;
      set({
        current: null,
        doc: null,
        dirty: false,
        saveState: 'saved',
        saveError: null,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        historyVersion: get().historyVersion + 1,
        ...historyMeta()
      });
      void useLibraryStore.getState().updateConfig({ lastProjectId: null });
      void get().refreshProjects();
    },

    createProject: async (name) => {
      await get().flush('flush');
      const record = await api.projectsCreate(name);
      await get().refreshProjects();
      history.clear();
      pasteCount = 0;
      set({
        current: record,
        doc: record.document,
        dirty: false,
        saveState: 'saved',
        saveError: null,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        historyVersion: get().historyVersion + 1,
        ...historyMeta()
      });
      void useLibraryStore.getState().updateConfig({ lastProjectId: record.id });
      void import('./generation').then(({ useGenerationStore }) => useGenerationStore.getState().hydrate(record.id));
      void useLibraryStore.getState().loadSessions(record.id);
    },

    renameProject: async (name) => {
      const current = get().current;
      if (!current) return;
      const nextName = name.trim().slice(0, 120);
      if (!nextName || nextName === current.name) return;
      await get().flush('flush');
      if (get().saveState === 'error') {
        useUiStore.getState().toast(errorMessage(get().saveError), 'error');
        return;
      }
      const record = await api.projectsRename(current.id, nextName);
      history.clear();
      set({
        current: record,
        doc: record.document,
        dirty: false,
        saveState: 'saved',
        historyVersion: get().historyVersion + 1,
        ...historyMeta()
      });
      void get().refreshProjects();
    },

    deleteProject: async (id, deleteExclusive = false) => {
      const isCurrent = get().current?.id === id;
      if (isCurrent) await get().flush('flush');
      await api.projectsDelete({ id, deleteExclusiveAssets: deleteExclusive });
      if (isCurrent) {
        history.clear();
        set({ current: null, doc: null, dirty: false, saveState: 'saved', selectedNodeIds: [], selectedEdgeIds: [], ...historyMeta() });
        void useLibraryStore.getState().updateConfig({ lastProjectId: null });
      }
      await get().refreshProjects();
    },

    restoreBackup: async (backupId) => {
      await get().flush('flush');
      const record = await api.projectsRestoreBackup(backupId);
      history.clear();
      set({
        current: record,
        doc: record.document,
        dirty: false,
        saveState: 'saved',
        saveError: null,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        historyVersion: get().historyVersion + 1,
        ...historyMeta()
      });
      void get().refreshProjects();
      void import('./generation').then(({ useGenerationStore }) => useGenerationStore.getState().hydrate(record.id));
      const sessions = await useLibraryStore.getState().loadSessions(record.id);
      get().reconcileSessions(sessions);
    },

    exportPackage: async () => {
      const current = get().current;
      if (!current) return;
      const toast = useUiStore.getState().toast;
      try {
        await get().flush('flush');
        const destPath = await api.chooseSavePath({
          title: t('dialog.exportTitle'),
          defaultPath: `${current.name}.canvas.zip`,
          filters: [{ name: t('dialog.exportFilters'), extensions: ['zip'] }]
        });
        if (!destPath) return;
        const result = await api.projectsExportPackage({ projectId: current.id, destPath });
        toast(t('hub.exportDone', { path: result.path }), 'success');
      } catch (error) {
        toast(errorMessage(error), 'error');
      }
    },

    importPackage: async () => {
      const toast = useUiStore.getState().toast;
      try {
        await get().flush('flush');
        const filePath = await api.choosePackageFile();
        if (!filePath) return;
        const result = await api.projectsImportPackage({ path: filePath });
        toast(t('hub.importDone', { name: result.project.name, assets: result.importedAssets, missing: result.missingAssets }), 'success');
        await get().refreshProjects();
        await get().openProject(result.project.id);
      } catch (error) {
        toast(errorMessage(error), 'error');
      }
    },

    flush: (reason = 'flush') => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      saveChain = saveChain.then(() => doSave(reason)).catch(() => undefined);
      return saveChain;
    },

    apply,

    commitSnapshot: (label, before) => {
      const state = get();
      const doc = state.doc;
      if (!doc || !before || before === doc) return;
      history.commit(label, before, doc);
      set({ historyVersion: state.historyVersion + 1, dirty: true, saveState: 'dirty', ...historyMeta() });
      scheduleSave();
    },

    setLive: (next) => {
      const state = get();
      if (!state.doc || next === state.doc) return;
      set({ doc: next, dirty: true, saveState: 'dirty' });
      scheduleSave();
    },

    setPositions: (positions) => {
      const state = get();
      const doc = state.doc;
      if (!doc) return;
      let changed = false;
      const nodes = doc.nodes.map((node) => {
        const pos = positions[node.id];
        if (!pos || (pos.x === node.x && pos.y === node.y)) return node;
        changed = true;
        return { ...node, x: pos.x, y: pos.y } as CanvasNode;
      });
      if (!changed) return;
      set({ doc: { ...doc, nodes }, dirty: true, saveState: 'dirty' });
      scheduleSave();
    },

    setDocViewport: (viewport) => {
      const state = get();
      const doc = state.doc;
      if (!doc) return;
      const next = setViewportPure(doc, viewport);
      if (next === doc) return;
      set({ doc: next, dirty: true, saveState: 'dirty' });
      scheduleSave();
    },

    undo: () => {
      const state = get();
      if (!state.doc) return;
      const result = history.undo(state.doc);
      if (!result) {
        useUiStore.getState().toast(t('toast.nothingToUndo'), 'info');
        return;
      }
      const remainingNodes = new Set(result.state.nodes.map((node) => node.id));
      const remainingEdges = new Set(result.state.edges.map((edge) => edge.id));
      set({
        doc: result.state,
        dirty: true,
        saveState: 'dirty',
        selectedNodeIds: state.selectedNodeIds.filter((id) => remainingNodes.has(id)),
        selectedEdgeIds: state.selectedEdgeIds.filter((id) => remainingEdges.has(id)),
        historyVersion: state.historyVersion + 1,
        ...historyMeta()
      });
      scheduleSave();
      useUiStore.getState().toast(t('toast.undoDone', { label: result.label }), 'info');
    },

    redo: () => {
      const state = get();
      if (!state.doc) return;
      const result = history.redo(state.doc);
      if (!result) {
        useUiStore.getState().toast(t('toast.nothingToRedo'), 'info');
        return;
      }
      const remainingNodes = new Set(result.state.nodes.map((node) => node.id));
      const remainingEdges = new Set(result.state.edges.map((edge) => edge.id));
      set({
        doc: result.state,
        dirty: true,
        saveState: 'dirty',
        selectedNodeIds: state.selectedNodeIds.filter((id) => remainingNodes.has(id)),
        selectedEdgeIds: state.selectedEdgeIds.filter((id) => remainingEdges.has(id)),
        historyVersion: state.historyVersion + 1,
        ...historyMeta()
      });
      scheduleSave();
      useUiStore.getState().toast(t('toast.redoDone', { label: result.label }), 'info');
    },

    setSelection: (nodeIds, edgeIds) => {
      const state = get();
      const sameNodes = state.selectedNodeIds.length === nodeIds.length && state.selectedNodeIds.every((id, index) => id === nodeIds[index]);
      const sameEdges = state.selectedEdgeIds.length === edgeIds.length && state.selectedEdgeIds.every((id, index) => id === edgeIds[index]);
      if (sameNodes && sameEdges) return;
      set({ selectedNodeIds: [...nodeIds], selectedEdgeIds: [...edgeIds] });
    },

    selectNode: (id) => set({ selectedNodeIds: id ? [id] : [], selectedEdgeIds: [] }),

    selectAll: () => {
      const doc = get().doc;
      if (!doc) return;
      set({ selectedNodeIds: doc.nodes.map((node) => node.id), selectedEdgeIds: [] });
    },

    copySelected: () => {
      const state = get();
      const doc = state.doc;
      if (!doc) return;
      const selected = new Set(state.selectedNodeIds);
      const nodes = doc.nodes.filter((node) => selected.has(node.id)).map((node) => structuredClone(node));
      if (nodes.length === 0) return;
      const nodeIds = new Set(nodes.map((node) => node.id));
      const edges = doc.edges.filter((edge) => nodeIds.has(edge.from.nodeId) && nodeIds.has(edge.to.nodeId)).map((edge) => structuredClone(edge));
      pasteCount = 0;
      set({ clipboard: { nodes, edges } });
    },

    cutSelected: () => {
      get().copySelected();
      if (get().clipboard) get().deleteSelected();
    },

    paste: () => {
      const state = get();
      const doc = state.doc;
      const clipboard = state.clipboard;
      const toast = useUiStore.getState().toast;
      if (!doc) return;
      if (!clipboard || clipboard.nodes.length === 0) {
        toast(t('toast.clipboardEmpty'), 'info');
        return;
      }
      pasteCount += 1;
      const offset = 40 * pasteCount;
      const idMap = new Map<string, string>();
      const newNodes: CanvasNode[] = clipboard.nodes.map((node) => {
        const id = newNodeId(node.type);
        idMap.set(node.id, id);
        return { ...structuredClone(node), id, x: node.x + offset, y: node.y + offset } as CanvasNode;
      });
      const newEdges: CanvasEdge[] = clipboard.edges
        .filter((edge) => idMap.has(edge.from.nodeId) && idMap.has(edge.to.nodeId))
        .map((edge) => ({
          id: newEdgeId(),
          kind: edge.kind,
          from: { nodeId: idMap.get(edge.from.nodeId) as string, port: edge.from.port },
          to: { nodeId: idMap.get(edge.to.nodeId) as string, port: edge.to.port }
        }));
      const next = addNodesAndEdges(doc, newNodes, newEdges);
      apply('粘贴节点', next);
      const newIds = newNodes.map((node) => node.id);
      set({ selectedNodeIds: newIds, selectedEdgeIds: [] });
      toast(t('toast.pasted'), 'success');
    },

    duplicateSelected: () => {
      const state = get();
      const doc = state.doc;
      if (!doc || state.selectedNodeIds.length === 0) return;
      const result = duplicateElements(doc, state.selectedNodeIds, 40);
      if (result.newIds.length === 0) return;
      apply('复制副本', result.doc);
      set({ selectedNodeIds: result.newIds, selectedEdgeIds: [] });
    },

    deleteSelected: () => {
      const state = get();
      const doc = state.doc;
      if (!doc) return;
      const nodeIds = state.selectedNodeIds.filter((id) => doc.nodes.some((node) => node.id === id));
      const edgeIds = state.selectedEdgeIds.filter((id) => doc.edges.some((edge) => edge.id === id));
      if (nodeIds.length === 0 && edgeIds.length === 0) return;
      const removedNodes = doc.nodes.filter((node) => nodeIds.includes(node.id));
      const generatorIds = removedNodes.filter((node) => node.type === 'generator').map((node) => node.id);
      const next = removeElements(doc, { nodeIds, edgeIds });
      apply(removedNodes.length > 0 ? '删除节点' : '删除连线', next);
      set({ selectedNodeIds: [], selectedEdgeIds: [] });
      if (generatorIds.length > 0 && state.current) {
        const projectId = state.current.id;
        void import('./generation').then(({ cancelJobsForNodes }) => cancelJobsForNodes(projectId, generatorIds));
      }
    },

    addPromptNode: (text, origin) => {
      const doc = get().doc;
      if (!doc) return null;
      const size = NODE_DEFAULT_SIZES.prompt;
      const pos = findFreePosition(doc, size.width, size.height, centerFor(size.width, size.height));
      const id = newNodeId('prompt');
      const node: CanvasNode = {
        id,
        type: 'prompt',
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        data: origin ? { text, origin } : { text }
      };
      apply('添加提示词节点', addNode(doc, node));
      set({ selectedNodeIds: [id], selectedEdgeIds: [] });
      focusNewNodes([id]);
      return id;
    },

    addPromptWithGenerator: (text, origin) => {
      const doc = get().doc;
      const current = get().current;
      if (!doc || !current) return null;
      const promptSize = NODE_DEFAULT_SIZES.prompt;
      const generatorSize = NODE_DEFAULT_SIZES.generator;
      const center = getCanvasInsertionPoint();
      const promptDesired = { x: Math.round(center.x - 380), y: Math.round(center.y - promptSize.height / 2 - 40) };
      const promptPos = findFreePosition(doc, promptSize.width, promptSize.height, promptDesired);
      const generatorDesired = { x: promptPos.x + promptSize.width + 90, y: promptPos.y + 30 };
      const generatorPos = findFreePosition(doc, generatorSize.width, generatorSize.height, generatorDesired, {
        ignoreNodeIds: []
      });
      const promptId = newNodeId('prompt');
      const generatorId = newNodeId('generator');
      const promptNode: CanvasNode = {
        id: promptId,
        type: 'prompt',
        x: promptPos.x,
        y: promptPos.y,
        width: promptSize.width,
        height: promptSize.height,
        data: origin ? { text, origin } : { text }
      };
      const generatorNode: CanvasNode = {
        id: generatorId,
        type: 'generator',
        x: generatorPos.x,
        y: generatorPos.y,
        width: generatorSize.width,
        height: generatorSize.height,
        data: makeGeneratorNodeData(false)
      };
      const edge = buildPromptEdge(promptId, generatorId);
      apply('用此提示词生成', addNodesAndEdges(doc, [promptNode, generatorNode], [edge]));
      set({ selectedNodeIds: [generatorId], selectedEdgeIds: [] });
      focusNewNodes([promptId, generatorId]);
      return generatorId;
    },

    addGeneratorNode: () => {
      const doc = get().doc;
      if (!doc) return null;
      const size = NODE_DEFAULT_SIZES.generator;
      const pos = findFreePosition(doc, size.width, size.height, centerFor(size.width, size.height));
      const id = newNodeId('generator');
      const node: CanvasNode = {
        id,
        type: 'generator',
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        data: makeGeneratorNodeData(true)
      };
      apply('添加生成节点', addNode(doc, node));
      set({ selectedNodeIds: [id], selectedEdgeIds: [] });
      focusNewNodes([id]);
      return id;
    },

    addFolderRefNode: (folderId) => {
      const doc = get().doc;
      if (!doc) return null;
      const size = NODE_DEFAULT_SIZES['folder-ref'];
      const pos = findFreePosition(doc, size.width, size.height, centerFor(size.width, size.height));
      const id = newNodeId('folder');
      const node: CanvasNode = {
        id,
        type: 'folder-ref',
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        data: { folderId, selectedPaths: [], recursive: false }
      };
      apply('添加文件夹节点', addNode(doc, node));
      set({ selectedNodeIds: [id], selectedEdgeIds: [] });
      focusNewNodes([id]);
      return id;
    },

    addImageNodeFromFolderEntry: (folderId, entry) => {
      const doc = get().doc;
      if (!doc) return null;
      const size = imageNodeSize(entry.width, entry.height);
      const pos = findFreePosition(doc, size.width, size.height, centerFor(size.width, size.height));
      const id = newNodeId('image');
      const node: ImageNode = {
        id,
        type: 'image',
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        data: {
          assetId: null,
          localRef: { folderId, relPath: entry.relPath },
          origin: 'folder-file',
          versions: [],
          currentVersion: 0,
          naturalWidth: entry.width,
          naturalHeight: entry.height,
          displayName: entry.name
        }
      };
      apply('添加文件夹图片', addNode(doc, node));
      set({ selectedNodeIds: [id], selectedEdgeIds: [] });
      focusNewNodes([id]);
      return id;
    },

    addImageNodesFromAssets: (assets) => {
      let doc = get().doc;
      if (!doc || assets.length === 0) return [];
      const library = useLibraryStore.getState();
      for (const asset of assets) library.putAsset(asset);
      const createdIds: string[] = [];
      const center = getCanvasInsertionPoint();
      let cursorX = center.x - 480;
      for (const asset of assets) {
        const size = imageNodeSize(asset.width, asset.height);
        const desired = { x: Math.round(cursorX), y: Math.round(center.y - size.height / 2) };
        const pos = findFreePosition(doc, size.width, size.height, desired);
        const id = newNodeId('image');
        const node: ImageNode = {
          id,
          type: 'image',
          x: pos.x,
          y: pos.y,
          width: size.width,
          height: size.height,
          data: {
            assetId: asset.id,
            localRef: null,
            origin: 'upload',
            versions: [],
            currentVersion: 0,
            naturalWidth: asset.width,
            naturalHeight: asset.height,
            displayName: asset.originalName ?? null
          }
        };
        doc = addNode(doc, node);
        createdIds.push(id);
        cursorX += size.width + 36;
      }
      apply('添加图片节点', doc);
      set({ selectedNodeIds: createdIds, selectedEdgeIds: [] });
      focusNewNodes(createdIds);
      return createdIds;
    },

    connect: (conn) => {
      const doc = get().doc;
      if (!doc) return false;
      const result = connectEdge(
        doc,
        {
          from: { nodeId: conn.source, port: conn.sourceHandle ?? '' },
          to: { nodeId: conn.target, port: conn.targetHandle ?? '' }
        },
        { replacePrompt: true }
      );
      if (!result.ok) {
        useUiStore.getState().toast(t('toast.cannotConnect', { message: result.message }), 'warning');
        return false;
      }
      apply(result.edge.kind === 'prompt' ? '连接提示词' : result.edge.kind === 'references' ? '连接参考来源' : '连接节点', result.doc);
      return true;
    },

    connectReference: (sourceNodeId, generatorNodeId) => {
      const doc = get().doc;
      if (!doc) return false;
      const source = getNode(doc, sourceNodeId);
      if (!source || (source.type !== 'image' && source.type !== 'folder-ref')) return false;
      const port = source.type === 'folder-ref' ? 'refs' : 'image';
      const result = connectEdge(doc, {
        from: { nodeId: sourceNodeId, port },
        to: { nodeId: generatorNodeId, port: 'references' }
      });
      if (!result.ok) {
        useUiStore.getState().toast(t('toast.cannotConnect', { message: result.message }), 'warning');
        return false;
      }
      apply('连接参考来源', result.doc);
      return true;
    },

    connectPrompt: (promptNodeId, generatorNodeId) => {
      const doc = get().doc;
      if (!doc) return false;
      const result = connectEdge(
        doc,
        { from: { nodeId: promptNodeId, port: 'prompt' }, to: { nodeId: generatorNodeId, port: 'prompt' } },
        { replacePrompt: true }
      );
      if (!result.ok) {
        useUiStore.getState().toast(t('toast.cannotConnect', { message: result.message }), 'warning');
        return false;
      }
      apply('连接提示词', result.doc);
      return true;
    },

    removeEdge: (edgeId) => {
      const doc = get().doc;
      if (!doc) return;
      const next = disconnectEdge(doc, edgeId);
      if (next === doc) return;
      apply('删除连线', next);
      set((state) => ({ selectedEdgeIds: state.selectedEdgeIds.filter((id) => id !== edgeId) }));
    },

    resizeNode: (nodeId, width, height) => {
      const doc = get().doc;
      if (!doc) return;
      apply('调整节点大小', resizeNodePure(doc, nodeId, width, height));
    },

    updateNodeData: (nodeId, type, updater, label, opts) => {
      const doc = get().doc;
      if (!doc) return;
      const applyUpdate = updateNodeDataPure as unknown as (
        document: ProjectDocument,
        id: string,
        nodeType: string,
        fn: (data: unknown) => unknown
      ) => ProjectDocument;
      const next = applyUpdate(doc, nodeId, type, updater as (data: unknown) => unknown);
      if (next === doc) return;
      apply(label, next, { history: opts?.history ?? true });
    },

    switchVersion: (nodeId, versionIndex) => {
      const doc = get().doc;
      if (!doc) return;
      apply('切换图片版本', setCurrentVersion(doc, nodeId, versionIndex));
    },

    applyPhotoCraftVersion: (event) => {
      const state = get();
      const doc = state.doc;
      const current = state.current;
      const library = useLibraryStore.getState();
      library.putAssetFromVersionEvent(event);
      library.upsertSession(event.session);
      if (!doc || !current || event.session.projectId !== current.id) return;
      const { session, version, width, height } = event;
      let resultNodeId: string | null = null;
      if (session.resultNodeId) {
        const bound = getNode(doc, session.resultNodeId);
        if (!bound || bound.type !== 'image') {
          // 用户已删除结果子节点：不自动复活节点
          return;
        }
        resultNodeId = bound.id;
      }
      if (!resultNodeId) {
        const sourceNode = getNode(doc, session.sourceNodeId);
        const size = imageNodeSize(width, height);
        const desired = sourceNode
          ? { x: sourceNode.x + sourceNode.width + 80, y: sourceNode.y }
          : centerFor(size.width, size.height);
        const pos = findFreePosition(doc, size.width, size.height, desired);
        const newId = newNodeId('image');
        let derivedFrom: string | null = session.sourceAssetId ?? null;
        if (!derivedFrom && sourceNode && sourceNode.type === 'image') {
          const ref = resolveImageRef(sourceNode);
          if (ref?.kind === 'asset') derivedFrom = ref.assetId;
        }
        const child: ImageNode = {
          id: newId,
          type: 'image',
          x: pos.x,
          y: pos.y,
          width: size.width,
          height: size.height,
          data: {
            assetId: version.assetId,
            localRef: null,
            origin: 'photocraft-edit',
            derivedFromAssetId: derivedFrom,
            sourceNodeId: session.sourceNodeId,
            editSessionId: session.id,
            versions: [],
            currentVersion: 0,
            naturalWidth: width,
            naturalHeight: height,
            displayName: version.label ?? 'PhotoCraft 修改'
          }
        };
        const edges = sourceNode ? [buildEditEdge(session.sourceNodeId, newId)] : [];
        const next = addNodesAndEdges(doc, [child], edges);
        apply('PhotoCraft 新版本', next);
        set({ selectedNodeIds: [newId], selectedEdgeIds: [] });
        void api
          .photocraftBindResult({ sessionId: session.id, resultNodeId: newId })
          .then((updated) => useLibraryStore.getState().upsertSession(updated))
          .catch(() => undefined);
      } else {
        const result = addImageVersion(doc, resultNodeId, version);
        if (result.doc !== doc) apply('PhotoCraft 新版本', result.doc);
      }
      useUiStore.getState().toast(t('toast.photoCraftVersion'), 'success');
    },

    reconcileSessions: (sessions) => {
      const state = get();
      const doc = state.doc;
      const current = state.current;
      if (!doc || !current) return;
      let next = doc;
      for (const session of sessions) {
        if (session.projectId !== current.id || session.versions.length === 0) continue;
        useLibraryStore.getState().upsertSession(session);
        const bound = session.resultNodeId ? getNode(next, session.resultNodeId) : undefined;
        if (session.resultNodeId && (!bound || bound.type !== 'image')) continue;
        if (!bound) {
          const first = session.versions[0] as ImageVersion;
          const sourceNode = getNode(next, session.sourceNodeId);
          const size = imageNodeSize(null, null);
          const desired = sourceNode ? { x: sourceNode.x + sourceNode.width + 80, y: sourceNode.y } : centerFor(size.width, size.height);
          const pos = findFreePosition(next, size.width, size.height, desired);
          const newId = newNodeId('image');
          const child: ImageNode = {
            id: newId,
            type: 'image',
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            data: {
              assetId: first.assetId,
              localRef: null,
              origin: 'photocraft-edit',
              derivedFromAssetId: session.sourceAssetId ?? null,
              sourceNodeId: session.sourceNodeId,
              editSessionId: session.id,
              versions: session.versions.slice(1),
              currentVersion: session.versions.length - 1,
              naturalWidth: null,
              naturalHeight: null,
              displayName: first.label ?? 'PhotoCraft 修改'
            }
          };
          const edges = sourceNode ? [buildEditEdge(session.sourceNodeId, newId)] : [];
          next = addNodesAndEdges(next, [child], edges);
          const sessionId = session.id;
          void api
            .photocraftBindResult({ sessionId, resultNodeId: newId })
            .then((updated) => useLibraryStore.getState().upsertSession(updated))
            .catch(() => undefined);
        } else {
          for (const version of session.versions) {
            const node = getNode(next, bound.id) as ImageNode;
            if (node.data.assetId === version.assetId) continue;
            if (node.data.versions.some((item) => item.assetId === version.assetId)) continue;
            const result = addImageVersion(next, bound.id, version);
            if (result.doc !== next) next = result.doc;
          }
        }
      }
      if (next !== doc) {
        set({ doc: next, dirty: true, saveState: 'dirty' });
        void get().flush('photocraft');
      }
    },

    applyGenerationResult: (job) => {
      if (job.status !== 'succeeded' || job.outputs.length === 0) return;
      if (processedJobs.has(job.id)) return;
      processedJobs.add(job.id);
      const library = useLibraryStore.getState();
      for (const output of job.outputs) {
        library.putAsset({
          id: output.assetId,
          url: output.url,
          thumbUrl: output.thumbUrl,
          width: output.width,
          height: output.height,
          mime: output.mime,
          bytes: output.bytes,
          originalName: null
        });
      }
      const state = get();
      const doc = state.doc;
      const current = state.current;
      const toast = useUiStore.getState().toast;
      if (!doc || !current || current.id !== job.projectId) return;
      const generator = getNode(doc, job.nodeId);
      if (!generator || generator.type !== 'generator') {
        // 生成节点已被删除：结果只留在素材库与任务历史中，不复活节点
        toast(t('generation.resultIgnored'), 'info');
        return;
      }
      let next = doc;
      const createdIds: string[] = [];
      const edges: CanvasEdge[] = [];
      job.outputs.forEach((output, index) => {
        const size = imageNodeSize(output.width, output.height);
        const desired = { x: generator.x + generator.width + 84, y: generator.y + index * (size.height + 28) };
        const pos = findFreePosition(next, size.width, size.height, desired);
        const id = newNodeId('image');
        const node: ImageNode = {
          id,
          type: 'image',
          x: pos.x,
          y: pos.y,
          width: size.width,
          height: size.height,
          data: {
            assetId: output.assetId,
            localRef: null,
            origin: 'generated',
            generationId: job.id,
            versions: [],
            currentVersion: 0,
            naturalWidth: output.width,
            naturalHeight: output.height,
            displayName: null
          }
        };
        next = addNode(next, node);
        edges.push(buildResultEdge(generator.id, id));
        createdIds.push(id);
      });
      for (const edge of edges) next = appendEdge(next, edge);
      apply('生成结果', next);
      set({ selectedNodeIds: createdIds, selectedEdgeIds: [] });
      toast(t('generation.succeededToast'), 'success');
    }
  };
});

// 仅用于类型完整性检查：FolderRefNode 在文档 schema 中使用
export type { FolderRefNode };
