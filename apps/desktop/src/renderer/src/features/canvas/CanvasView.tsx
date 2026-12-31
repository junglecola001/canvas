import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type NodeTypes,
  type IsValidConnection
} from '@xyflow/react';
import { FileImage, FolderPlus, ImagePlus, Sparkles, Type } from 'lucide-react';
import { checkConnection, MAX_ZOOM, MIN_ZOOM, NODE_DEFAULT_SIZES, type EdgeKind } from '@canvas/canvas-core';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { useGenerationStore } from '../../stores/generation';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { cn } from '../../components/primitives';
import { registerCanvasController, type CanvasController } from './canvasController';
import { FolderRefNodeView } from './nodes/FolderRefNode';
import { GeneratorNodeView } from './nodes/GeneratorNode';
import { ImageNodeView } from './nodes/ImageNode';
import { PromptNodeView } from './nodes/PromptNode';
import type { CanvasRFNode } from './nodes/types';

const nodeTypes: NodeTypes = {
  prompt: PromptNodeView,
  'folder-ref': FolderRefNodeView,
  generator: GeneratorNodeView,
  image: ImageNodeView
};

const EDGE_COLORS: Record<EdgeKind, string> = {
  prompt: 'var(--node-prompt)',
  references: 'var(--node-folder)',
  result: 'var(--node-gen)',
  edit: 'var(--node-image)'
};

const MINIMAP_COLORS: Record<string, string> = {
  prompt: 'var(--node-prompt)',
  'folder-ref': 'var(--node-folder)',
  generator: 'var(--node-gen)',
  image: 'var(--node-image)'
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function ZoomControls() {
  const zoom = useViewport().zoom;
  const fitView = useReactFlow().fitView;
  const zoomTo = useReactFlow().zoomTo;
  const [spacePressed, setSpacePressed] = useState(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isEditableTarget(event.target)) setSpacePressed(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false);
    };
    const blur = () => setSpacePressed(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
  void spacePressed;
  return (
    <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-line bg-panel/90 px-1.5 py-0.5 text-[11.5px] text-ink2 shadow-sm backdrop-blur">
      <button type="button" className="rounded px-1.5 py-0.5 hover:bg-panel2 hover:text-ink" title={t('canvas.fitView')} onClick={() => void fitView({ padding: 0.22, maxZoom: 1.1, duration: 220 })}>
        {t('canvas.fitView')}
      </button>
      <span className="h-3 w-px bg-line" />
      <button type="button" className="min-w-[44px] rounded px-1.5 py-0.5 tabular-nums hover:bg-panel2 hover:text-ink" title={t('canvas.zoom100')} onClick={() => void zoomTo(1, { duration: 180 })}>
        {Math.round(zoom * 100)}%
      </button>
    </div>
  );
}

function EmptyCanvas() {
  const openLeftPanel = useUiStore((state) => state.openLeftPanel);
  const addGeneratorNode = useWorkspaceStore((state) => state.addGeneratorNode);
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
      <div className="pointer-events-auto w-full max-w-[720px] rounded-2xl border border-line bg-panel/92 p-7 shadow-[var(--shadow-md)] backdrop-blur-sm">
        <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-accent uppercase">
          <Sparkles className="h-3.5 w-3.5" />
          {t('app.tagline')}
        </div>
        <h2 className="text-[20px] font-semibold tracking-tight text-ink">{t('canvas.emptyTitle')}</h2>
        <p className="mt-1.5 max-w-[560px] text-[12.5px] leading-relaxed text-ink2">{t('canvas.emptySubtitle')}</p>
        <div className="mt-5 grid grid-cols-3 gap-3">
          <button
            type="button"
            className="focus-ring group flex flex-col items-start gap-2 rounded-xl border border-line bg-panel p-4 text-left transition-[border-color,box-shadow] hover:border-[var(--node-prompt)] hover:shadow-[var(--shadow-sm)]"
            onClick={() => openLeftPanel('prompts')}
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-prompt) 16%, transparent)', color: 'var(--node-prompt)' }}>
              <Type className="h-4.5 w-4.5" />
            </span>
            <span className="text-[13px] font-semibold text-ink">{t('canvas.startFromPrompt')}</span>
            <span className="text-[11.5px] leading-snug text-ink3">{t('canvas.startFromPromptHint')}</span>
          </button>
          <button
            type="button"
            className="focus-ring group flex flex-col items-start gap-2 rounded-xl border border-line bg-panel p-4 text-left transition-[border-color,box-shadow] hover:border-[var(--node-folder)] hover:shadow-[var(--shadow-sm)]"
            onClick={() => openLeftPanel('folders')}
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-folder) 16%, transparent)', color: 'var(--node-folder)' }}>
              <FolderPlus className="h-4.5 w-4.5" />
            </span>
            <span className="text-[13px] font-semibold text-ink">{t('canvas.addLocalFolder')}</span>
            <span className="text-[11.5px] leading-snug text-ink3">{t('canvas.addLocalFolderHint')}</span>
          </button>
          <button
            type="button"
            className="focus-ring group flex flex-col items-start gap-2 rounded-xl border border-line bg-panel p-4 text-left transition-[border-color,box-shadow] hover:border-[var(--node-gen)] hover:shadow-[var(--shadow-sm)]"
            onClick={() => addGeneratorNode()}
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--node-gen) 16%, transparent)', color: 'var(--node-gen)' }}>
              <Sparkles className="h-4.5 w-4.5" />
            </span>
            <span className="text-[13px] font-semibold text-ink">{t('canvas.directGenerate')}</span>
            <span className="text-[11.5px] leading-snug text-ink3">{t('canvas.directGenerateHint')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function StatusBarOverlay() {
  const saveState = useWorkspaceStore((state) => state.saveState);
  const saveError = useWorkspaceStore((state) => state.saveError);
  const flush = useWorkspaceStore((state) => state.flush);
  const projectId = useWorkspaceStore((state) => state.current?.id);
  const jobs = useGenerationStore((state) => state.jobs);
  const activeJobs = Object.values(jobs).filter((job) => job.projectId === projectId && ['queued', 'preparing', 'submitting', 'running', 'downloading'].includes(job.status)).length;

  let label: string;
  let dotClass: string;
  if (saveState === 'saved') {
    label = t('topbar.save.saved');
    dotClass = 'bg-ok';
  } else if (saveState === 'saving') {
    label = t('topbar.save.saving');
    dotClass = 'bg-info';
  } else if (saveState === 'error') {
    label = t('canvas.saveFailed', { message: saveError ?? '' });
    dotClass = 'bg-err';
  } else {
    label = t('topbar.save.dirty');
    dotClass = 'bg-warn';
  }

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-2">
      <button
        type="button"
        className="pointer-events-auto flex max-w-[320px] items-center gap-1.5 rounded-lg border border-line bg-panel/90 px-2.5 py-1 text-[11.5px] text-ink2 shadow-sm backdrop-blur hover:text-ink"
        title={saveState === 'error' ? t('topbar.save.retry') : label}
        onClick={() => void flush('manual')}
      >
        <span className={cn('h-1.5 w-1.5 flex-none rounded-full', dotClass, saveState === 'saving' && 'pulse')} />
        <span className="truncate">{label}</span>
      </button>
      {activeJobs > 0 && (
        <span className="flex items-center gap-1.5 rounded-lg border border-line bg-panel/90 px-2.5 py-1 text-[11.5px] text-warn shadow-sm backdrop-blur">
          <Sparkles className="h-3 w-3" />
          {t('generation.activeCount', { count: activeJobs })}
        </span>
      )}
    </div>
  );
}

function CanvasInner({ projectId }: { projectId: string }) {
  const rf = useReactFlow<CanvasRFNode, Edge>();
  const containerRef = useRef<HTMLDivElement>(null);
  const dragBeforeRef = useRef<ReturnType<typeof useWorkspaceStore.getState>['doc']>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [quickAdd, setQuickAdd] = useState<{ x: number; y: number; flowX: number; flowY: number } | null>(null);

  const doc = useWorkspaceStore((state) => state.doc);
  const selectedNodeIds = useWorkspaceStore((state) => state.selectedNodeIds);
  const selectedEdgeIds = useWorkspaceStore((state) => state.selectedEdgeIds);
  const theme = useUiStore((state) => state.resolvedTheme);
  const toast = useUiStore((state) => state.toast);

  const register = useCallback(
    (controller: CanvasController | null) => registerCanvasController(controller),
    []
  );

  useEffect(() => {
    const controller: CanvasController = {
      getCenterInFlow: () => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        return rf.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      },
      getViewport: () => rf.getViewport(),
      fitView: () => {
        void rf.fitView({ padding: 0.22, maxZoom: 1.1, duration: 220 }).catch(() => undefined);
      },
      zoomTo: (zoom) => {
        void rf.zoomTo(zoom, { duration: 180 }).catch(() => undefined);
      },
      focusNodes: (nodeIds) => {
        void rf.fitView({ nodes: nodeIds.map((id) => ({ id })), padding: 0.35, maxZoom: 1, duration: 260 }).catch(() => undefined);
      },
      screenToFlow: (clientX, clientY) => rf.screenToFlowPosition({ x: clientX, y: clientY })
    };
    register(controller);
    return () => register(null);
  }, [rf, register]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isEditableTarget(event.target)) {
        event.preventDefault();
        setSpacePressed(true);
        setQuickAdd(null);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false);
    };
    const blur = () => setSpacePressed(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // 粘贴剪贴板中的图片
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (useUiStore.getState().chatOpen || isEditableTarget(event.target)) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      const imageItems: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageItems.push(file);
        }
      }
      if (imageItems.length === 0) return;
      event.preventDefault();
      void (async () => {
        try {
          const records = [];
          for (const file of imageItems.slice(0, 10)) {
            const buffer = new Uint8Array(await file.arrayBuffer());
            records.push(await api.assetsImportBuffer({ bytes: buffer, originalName: file.name || 'pasted.png', sourceKind: 'paste' }));
          }
          if (useWorkspaceStore.getState().current?.id !== projectId) return;
          useWorkspaceStore.getState().addImageNodesFromAssets(records);
          toast(t('canvas.importedImages', { count: records.length }), 'success');
        } catch (error) {
          toast(t('canvas.importFailed', { message: errorMessage(error) }), 'error');
        }
      })();
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [projectId, toast]);

  const rfNodes: CanvasRFNode[] = useMemo(() => {
    if (!doc) return [];
    return doc.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: { x: node.x, y: node.y },
      width: node.width,
      height: node.height,
      style: { width: node.width, height: node.height },
      selected: selectedNodeIds.includes(node.id),
      data: { doc: node }
    }));
  }, [doc, selectedNodeIds]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!doc) return [];
    return doc.edges.map((edge) => ({
      id: edge.id,
      source: edge.from.nodeId,
      target: edge.to.nodeId,
      sourceHandle: edge.from.port,
      targetHandle: edge.to.port,
      selected: selectedEdgeIds.includes(edge.id),
      style: {
        stroke: EDGE_COLORS[edge.kind],
        strokeOpacity: edge.kind === 'result' || edge.kind === 'edit' ? 0.6 : 0.95
      },
      markerEnd: { type: MarkerType.ArrowClosed, color: EDGE_COLORS[edge.kind], width: 16, height: 16 }
    }));
  }, [doc, selectedEdgeIds]);

  const handleNodesChange = useCallback((changes: NodeChange<CanvasRFNode>[]) => {
    const positions: Record<string, { x: number; y: number }> = {};
    let hasPositions = false;
    const removeIds: string[] = [];
    const selectChanges: Array<{ id: string; selected: boolean }> = [];
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        positions[change.id] = change.position;
        hasPositions = true;
      } else if (change.type === 'remove') {
        removeIds.push(change.id);
      } else if (change.type === 'select') {
        selectChanges.push({ id: change.id, selected: Boolean(change.selected) });
      }
    }
    if (hasPositions) useWorkspaceStore.getState().setPositions(positions);
    if (selectChanges.length > 0) {
      // 受控模式下必须把 React Flow 的 select 变更写回文档选中状态，否则点击节点不会选中
      const store = useWorkspaceStore.getState();
      const next = new Set(store.selectedNodeIds);
      for (const change of selectChanges) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      store.setSelection([...next], store.selectedEdgeIds);
    }
    if (removeIds.length > 0) {
      const store = useWorkspaceStore.getState();
      store.setSelection(removeIds, []);
      store.deleteSelected();
    }
  }, []);

  const handleEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selectChanges: Array<{ id: string; selected: boolean }> = [];
    for (const change of changes) {
      if (change.type === 'remove') useWorkspaceStore.getState().removeEdge(change.id);
      else if (change.type === 'select') selectChanges.push({ id: change.id, selected: Boolean(change.selected) });
    }
    if (selectChanges.length > 0) {
      const store = useWorkspaceStore.getState();
      const next = new Set(store.selectedEdgeIds);
      for (const change of selectChanges) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      store.setSelection(store.selectedNodeIds, [...next]);
    }
  }, []);

  const handleSelectionChange = useCallback(({ nodes, edges }: { nodes: CanvasRFNode[]; edges: Edge[] }) => {
    useWorkspaceStore.getState().setSelection(
      nodes.map((node) => node.id),
      edges.map((edge) => edge.id)
    );
  }, []);

  const isValidConnection: IsValidConnection = useCallback((connection) => {
    const currentDoc = useWorkspaceStore.getState().doc;
    if (!currentDoc) return false;
    const check = checkConnection(currentDoc, {
      from: { nodeId: String(connection.source ?? ''), port: String(connection.sourceHandle ?? '') },
      to: { nodeId: String(connection.target ?? ''), port: String(connection.targetHandle ?? '') }
    });
    return check.ok || (!check.ok && check.code === 'prompt_occupied');
  }, []);

  const handleConnect = useCallback((connection: Connection) => {
    useWorkspaceStore.getState().connect({
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle,
      targetHandle: connection.targetHandle
    });
  }, []);

  const handleNodeDragStart = useCallback(() => {
    dragBeforeRef.current = useWorkspaceStore.getState().doc;
  }, []);

  const handleNodeDragStop = useCallback(() => {
    useWorkspaceStore.getState().commitSnapshot('移动节点', dragBeforeRef.current);
    dragBeforeRef.current = null;
  }, []);

  const handleMoveEnd = useCallback((_event: unknown, viewport: { x: number; y: number; zoom: number }) => {
    useWorkspaceStore.getState().setDocViewport(viewport);
  }, []);

  const importImages = useCallback(async () => {
    try {
      const paths = await api.chooseImageFiles();
      if (!paths || paths.length === 0) return;
      const records = await api.assetsImportPaths({ paths, sourceKind: 'upload' });
      if (useWorkspaceStore.getState().current?.id !== projectId) return;
      useWorkspaceStore.getState().addImageNodesFromAssets(records);
      toast(t('canvas.importedImages', { count: records.length }), 'success');
    } catch (error) {
      toast(t('canvas.importFailed', { message: errorMessage(error) }), 'error');
    }
  }, [projectId, toast]);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return;
      event.preventDefault();
      void (async () => {
        try {
          const records = [];
          for (const file of files.slice(0, 20)) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            records.push(await api.assetsImportBuffer({ bytes, originalName: file.name, sourceKind: 'upload' }));
          }
          if (useWorkspaceStore.getState().current?.id !== projectId) return;
          useWorkspaceStore.getState().addImageNodesFromAssets(records);
          toast(t('canvas.importedImages', { count: records.length }), 'success');
        } catch (error) {
          toast(t('canvas.importFailed', { message: errorMessage(error) }), 'error');
        }
      })();
    },
    [projectId, toast]
  );

  const handleWrapperDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!target.classList.contains('react-flow__pane')) return;
    const point = rf.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    setQuickAdd({ x: event.clientX, y: event.clientY, flowX: point.x, flowY: point.y });
  }, [rf]);

  const placeNodeAt = useCallback((id: string | null, width: number, height: number, flowX: number, flowY: number) => {
    if (!id) return;
    useWorkspaceStore.getState().setPositions({ [id]: { x: Math.round(flowX - width / 2), y: Math.round(flowY - height / 2) } });
  }, []);

  useEffect(() => {
    if (!quickAdd) return;
    const close = () => setQuickAdd(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuickAdd(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [quickAdd]);

  if (!doc) return null;

  return (
    <div
      ref={containerRef}
      className="canvas-wrap"
      onDoubleClick={handleWrapperDoubleClick}
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
      }}
      onDrop={handleDrop}
    >
      <ReactFlow<CanvasRFNode, Edge>
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onSelectionChange={handleSelectionChange}
        onConnect={handleConnect}
        isValidConnection={isValidConnection}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        onMoveEnd={handleMoveEnd}
        onPaneClick={() => setQuickAdd(null)}
        defaultViewport={doc.viewport}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        zoomOnScroll
        zoomOnPinch
        zoomOnDoubleClick={false}
        panOnScroll={false}
        panOnDrag={spacePressed ? [0, 1] : [1]}
        selectionOnDrag={!spacePressed}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode="Shift"
        deleteKeyCode={null}
        elevateNodesOnSelect
        onlyRenderVisibleElements={doc.nodes.length > 220}
        proOptions={{ hideAttribution: true }}
        colorMode={theme}
        style={{ width: '100%', height: '100%' }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.5} color="var(--canvas-dot)" />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          style={{ width: 168, height: 108, background: 'var(--panel)' }}
          maskColor="color-mix(in srgb, var(--canvas) 72%, transparent)"
          nodeColor={(node) => MINIMAP_COLORS[(node.data as { doc?: { type?: string } })?.doc?.type ?? ''] ?? 'var(--border-strong)'}
          nodeStrokeWidth={0}
          nodeBorderRadius={3}
        />
      </ReactFlow>

      {doc.nodes.length === 0 && <EmptyCanvas />}

      <div className="pointer-events-none absolute right-3 bottom-[136px] z-10 flex flex-col items-end gap-2">
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            className="flex h-7 items-center gap-1 rounded-lg border border-line bg-panel/90 px-2 text-[11.5px] text-ink2 shadow-sm backdrop-blur hover:text-ink"
            onClick={() => void importImages()}
          >
            <ImagePlus className="h-3.5 w-3.5" />
            {t('canvas.importImages')}
          </button>
          <ZoomControls />
        </div>
      </div>

      <StatusBarOverlay />

      {quickAdd && (
        <div
          className="animate-pop fixed z-40 w-[190px] overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-[var(--shadow-md)]"
          style={{ left: Math.min(quickAdd.x, window.innerWidth - 210), top: Math.min(quickAdd.y, window.innerHeight - 170) }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="px-3 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-wider text-ink3 uppercase">{t('canvas.quickAdd')}</div>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink"
            onClick={() => {
              const id = useWorkspaceStore.getState().addPromptNode('');
              placeNodeAt(id, NODE_DEFAULT_SIZES.prompt.width, NODE_DEFAULT_SIZES.prompt.height, quickAdd.flowX, quickAdd.flowY);
              setQuickAdd(null);
            }}
          >
            <Type className="h-3.5 w-3.5" style={{ color: 'var(--node-prompt)' }} />
            {t('canvas.addPrompt')}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink"
            onClick={() => {
              const id = useWorkspaceStore.getState().addGeneratorNode();
              placeNodeAt(id, NODE_DEFAULT_SIZES.generator.width, NODE_DEFAULT_SIZES.generator.height, quickAdd.flowX, quickAdd.flowY);
              setQuickAdd(null);
            }}
          >
            <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--node-gen)' }} />
            {t('canvas.addGenerator')}
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink"
            onClick={() => {
              setQuickAdd(null);
              void importImages();
            }}
          >
            <FileImage className="h-3.5 w-3.5" style={{ color: 'var(--node-image)' }} />
            {t('canvas.importImages')}
          </button>
        </div>
      )}
    </div>
  );
}

/** 无限画布视图：@xyflow/react 负责平移缩放/框选/连线/小地图，文档数据始终来自 canvas-core。 */
export function CanvasView({ projectId }: { projectId: string }) {
  return (
    <ReactFlowProvider>
      <CanvasInner projectId={projectId} />
    </ReactFlowProvider>
  );
}
