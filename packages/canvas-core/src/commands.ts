import { buildEdge, checkConnection, getNode, type ConnectionRequest } from './connections';
import { clampViewport } from './document';
import { newEdgeId, newNodeId, newVersionId } from './ids';
import type {
  CanvasEdge,
  CanvasNode,
  EdgeKind,
  ImageNode,
  ImageVersion,
  ProjectDocument,
  Viewport
} from './schema';

/** 所有文档修改都是纯函数：返回新文档对象，不修改入参，方便与 Zustand/React 的不可变更新配合。 */

export function addNode(doc: ProjectDocument, node: CanvasNode): ProjectDocument {
  if (doc.nodes.some((item) => item.id === node.id)) {
    throw new Error(`节点 id 已存在：${node.id}`);
  }
  return { ...doc, nodes: [...doc.nodes, node] };
}

export function addNodesAndEdges(
  doc: ProjectDocument,
  nodes: CanvasNode[],
  edges: CanvasEdge[] = []
): ProjectDocument {
  for (const node of nodes) {
    if (doc.nodes.some((item) => item.id === node.id) || nodes.filter((n) => n.id === node.id).length > 1) {
      throw new Error(`节点 id 重复：${node.id}`);
    }
  }
  return { ...doc, nodes: [...doc.nodes, ...nodes], edges: [...doc.edges, ...edges] };
}

/** 删除节点及其相连的所有边，或只删除指定边。 */
export function removeElements(
  doc: ProjectDocument,
  selection: { nodeIds?: string[]; edgeIds?: string[] }
): ProjectDocument {
  const nodeIds = new Set(selection.nodeIds ?? []);
  const edgeIds = new Set(selection.edgeIds ?? []);
  if (nodeIds.size === 0 && edgeIds.size === 0) return doc;
  return {
    ...doc,
    nodes: doc.nodes.filter((node) => !nodeIds.has(node.id)),
    edges: doc.edges.filter(
      (edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.from.nodeId) && !nodeIds.has(edge.to.nodeId)
    )
  };
}

export function updateNode(
  doc: ProjectDocument,
  nodeId: string,
  patch: Partial<Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>>
): ProjectDocument {
  let changed = false;
  const nodes = doc.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const next = { ...node, ...patch } as CanvasNode;
    const same =
      next.x === node.x && next.y === node.y && next.width === node.width && next.height === node.height;
    if (same) return node;
    changed = true;
    return next;
  });
  return changed ? { ...doc, nodes } : doc;
}

/** 批量更新节点坐标（拖拽过程中高频调用，不产生历史记录）。 */
export function moveNodes(
  doc: ProjectDocument,
  positions: Record<string, { x: number; y: number }>
): ProjectDocument {
  let changed = false;
  const nodes = doc.nodes.map((node) => {
    const pos = positions[node.id];
    if (!pos) return node;
    if (pos.x === node.x && pos.y === node.y) return node;
    changed = true;
    return { ...node, x: pos.x, y: pos.y } as CanvasNode;
  });
  return changed ? { ...doc, nodes } : doc;
}

export function resizeNode(
  doc: ProjectDocument,
  nodeId: string,
  width: number,
  height: number
): ProjectDocument {
  const w = Math.min(4000, Math.max(80, Math.round(width)));
  const h = Math.min(4000, Math.max(60, Math.round(height)));
  return updateNode(doc, nodeId, { width: w, height: h });
}

type NodeOfType<K extends CanvasNode['type']> = Extract<CanvasNode, { type: K }>;

/** 更新指定类型节点的 data（返回新对象）。 */
export function updateNodeData<K extends CanvasNode['type']>(
  doc: ProjectDocument,
  nodeId: string,
  type: K,
  updater: (data: NodeOfType<K>['data']) => NodeOfType<K>['data']
): ProjectDocument {
  let changed = false;
  const nodes = doc.nodes.map((node) => {
    if (node.id !== nodeId || node.type !== type) return node;
    const typedData = (node as unknown as { data: NodeOfType<K>['data'] }).data;
    const nextData = updater(typedData);
    if (nextData === typedData) return node;
    changed = true;
    return { ...node, data: nextData } as unknown as CanvasNode;
  });
  return changed ? { ...doc, nodes } : doc;
}

export function setViewport(doc: ProjectDocument, viewport: Viewport): ProjectDocument {
  const next = clampViewport(viewport);
  if (next.x === doc.viewport.x && next.y === doc.viewport.y && next.zoom === doc.viewport.zoom) return doc;
  return { ...doc, viewport: next };
}

export type ConnectResult =
  | { ok: true; doc: ProjectDocument; edge: CanvasEdge }
  | { ok: false; code: string; message: string };

/**
 * 建立连接。`replacePrompt: true` 时，若目标生成节点已有提示词边，会先移除旧边再连接。
 */
export function connectEdge(
  doc: ProjectDocument,
  conn: ConnectionRequest,
  opts?: { replacePrompt?: boolean; edgeId?: string }
): ConnectResult {
  const ignoreEdgeId =
    opts?.replacePrompt && opts?.edgeId
      ? opts.edgeId
      : opts?.replacePrompt
        ? doc.edges.find(
            (edge) =>
              edge.kind === 'prompt' && edge.to.nodeId === conn.to.nodeId && conn.to.port === 'prompt'
          )?.id
        : undefined;
  const check = checkConnection(doc, conn, { ignoreEdgeId });
  if (!check.ok) return check;
  const edge = buildEdge(conn, check.kind, opts?.edgeId ?? newEdgeId());
  let next = doc;
  if (check.kind === 'prompt') {
    const removed = doc.edges.filter((item) => item.kind === 'prompt' && item.to.nodeId === conn.to.nodeId);
    if (removed.length) {
      const removedIds = new Set(removed.map((item) => item.id));
      next = { ...next, edges: next.edges.filter((item) => !removedIds.has(item.id)) };
    }
  }
  next = { ...next, edges: [...next.edges, edge] };
  return { ok: true, doc: next, edge };
}

/** 直接追加一条已经构造好的边（用于程序化创建结果边/编辑边），会做基本重复检查。 */
export function appendEdge(doc: ProjectDocument, edge: CanvasEdge): ProjectDocument {
  const duplicated = doc.edges.some(
    (item) =>
      item.kind === edge.kind &&
      item.from.nodeId === edge.from.nodeId &&
      item.from.port === edge.from.port &&
      item.to.nodeId === edge.to.nodeId &&
      item.to.port === edge.to.port
  );
  if (duplicated) return doc;
  return { ...doc, edges: [...doc.edges, edge] };
}

export function disconnectEdge(doc: ProjectDocument, edgeId: string): ProjectDocument {
  if (!doc.edges.some((edge) => edge.id === edgeId)) return doc;
  return { ...doc, edges: doc.edges.filter((edge) => edge.id !== edgeId) };
}

export function edgesOfKind(doc: ProjectDocument, kind: EdgeKind): CanvasEdge[] {
  return doc.edges.filter((edge) => edge.kind === kind);
}

/** 返回连接到某个生成节点的提示词（最多一条）。 */
export function promptTextForGenerator(doc: ProjectDocument, generatorNodeId: string): string | null {
  const generator = getNode(doc, generatorNodeId);
  if (!generator || generator.type !== 'generator') return null;
  if (generator.data.promptMode === 'inline') return generator.data.inlinePrompt;
  const edge = doc.edges.find((item) => item.kind === 'prompt' && item.to.nodeId === generatorNodeId);
  if (!edge) return null;
  const promptNode = getNode(doc, edge.from.nodeId);
  return promptNode && promptNode.type === 'prompt' ? promptNode.data.text : null;
}

export type ResolvedImageRef =
  | { kind: 'asset'; assetId: string }
  | { kind: 'folder'; folderId: string; relPath: string };

/** 解析图片节点当前应显示的素材/本地文件引用。 */
export function resolveImageRef(node: ImageNode): ResolvedImageRef | null {
  const data = node.data;
  if (data.currentVersion > 0) {
    const version = data.versions[data.currentVersion - 1];
    if (version?.assetId) return { kind: 'asset', assetId: version.assetId };
  }
  if (data.assetId) return { kind: 'asset', assetId: data.assetId };
  if (data.localRef) return { kind: 'folder', folderId: data.localRef.folderId, relPath: data.localRef.relPath };
  return null;
}

/** 图片节点所有版本的素材 id（含原始素材，用于 GC 与导出）。 */
export function imageNodeAssetIds(node: ImageNode): string[] {
  const ids = new Set<string>();
  if (node.data.assetId) ids.add(node.data.assetId);
  for (const version of node.data.versions) ids.add(version.assetId);
  if (node.data.derivedFromAssetId) ids.add(node.data.derivedFromAssetId);
  return [...ids];
}

export function makeImageVersion(input: {
  assetId: string;
  source?: ImageVersion['source'];
  sessionId?: string;
  label?: string;
  createdAt?: string;
  id?: string;
}): ImageVersion {
  const version: ImageVersion = {
    id: input.id ?? newVersionId(),
    assetId: input.assetId,
    createdAt: input.createdAt ?? new Date().toISOString()
  };
  if (input.source) version.source = input.source;
  if (input.sessionId) version.sessionId = input.sessionId;
  if (input.label) version.label = input.label;
  return version;
}

/** 向图片节点的 versions 追加版本；默认把 currentVersion 指向新版本。重复的 assetId 会被忽略。 */
export function addImageVersion(
  doc: ProjectDocument,
  nodeId: string,
  version: ImageVersion,
  opts?: { makeCurrent?: boolean }
): { doc: ProjectDocument; added: boolean } {
  const node = getNode(doc, nodeId);
  if (!node || node.type !== 'image') return { doc, added: false };
  const existingIndex = node.data.versions.findIndex((item) => item.assetId === version.assetId);
  if (existingIndex >= 0) {
    if (opts?.makeCurrent === false) return { doc, added: false };
    return { doc: setCurrentVersion(doc, nodeId, existingIndex + 1), added: false };
  }
  const versions = [...node.data.versions, version];
  const next = updateNodeData(doc, nodeId, 'image', (data) => ({
    ...data,
    versions,
    currentVersion: opts?.makeCurrent === false ? data.currentVersion : versions.length
  }));
  return { doc: next, added: true };
}

/** 切换版本：0 = 原始素材，1..n = versions 下标 + 1。越界会被夹紧。 */
export function setCurrentVersion(doc: ProjectDocument, nodeId: string, versionIndex: number): ProjectDocument {
  return updateNodeData(doc, nodeId, 'image', (data) => {
    const clamped = Math.max(0, Math.min(data.versions.length, Math.trunc(versionIndex)));
    if (clamped === data.currentVersion) return data;
    return { ...data, currentVersion: clamped };
  });
}

export interface DuplicateResult {
  doc: ProjectDocument;
  newIds: string[];
  idMap: Record<string, string>;
}

/**
 * 复制选中的节点与它们之间的连线。新节点整体偏移 offset，并为每个节点生成新 id。
 * 复制的节点保留原素材引用（不复制素材文件）。
 */
export function duplicateElements(doc: ProjectDocument, nodeIds: string[], offset = 40): DuplicateResult {
  const selected = doc.nodes.filter((node) => nodeIds.includes(node.id));
  if (!selected.length) return { doc, newIds: [], idMap: {} };
  const idMap: Record<string, string> = {};
  const newNodes: CanvasNode[] = selected.map((node) => {
    const id = newNodeId(node.type);
    idMap[node.id] = id;
    return { ...node, id, x: node.x + offset, y: node.y + offset } as CanvasNode;
  });
  const selectedSet = new Set(selected.map((node) => node.id));
  const newEdges: CanvasEdge[] = [];
  for (const edge of doc.edges) {
    if (!selectedSet.has(edge.from.nodeId) || !selectedSet.has(edge.to.nodeId)) continue;
    const fromId = idMap[edge.from.nodeId];
    const toId = idMap[edge.to.nodeId];
    if (!fromId || !toId) continue;
    newEdges.push({
      id: newEdgeId(),
      kind: edge.kind,
      from: { nodeId: fromId, port: edge.from.port },
      to: { nodeId: toId, port: edge.to.port }
    });
  }
  const next = addNodesAndEdges(doc, newNodes, newEdges);
  return { doc: next, newIds: newNodes.map((node) => node.id), idMap };
}

/** 收集文档中引用的全部素材 id（GC、导出包与完整性检查使用）。 */
export function collectAssetIds(doc: ProjectDocument): string[] {
  const ids = new Set<string>();
  for (const node of doc.nodes) {
    if (node.type === 'image') {
      for (const id of imageNodeAssetIds(node)) ids.add(id);
    }
  }
  return [...ids];
}

/** 统计引用某个素材的所有图片节点。 */
export function nodesReferencingAsset(doc: ProjectDocument, assetId: string): ImageNode[] {
  return doc.nodes.filter(
    (node): node is ImageNode => node.type === 'image' && imageNodeAssetIds(node).includes(assetId)
  );
}
