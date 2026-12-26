import { newEdgeId } from './ids';
import type { CanvasEdge, CanvasNode, EdgeKind, ProjectDocument } from './schema';

/** 端口 id 约定（与 React Flow Handle 的 id 保持一致）。 */
export const PORTS = {
  promptOut: 'prompt',
  refsOut: 'refs',
  imageIn: 'image',
  imageOut: 'image',
  generatorPrompt: 'prompt',
  generatorReferences: 'references',
  generatorResult: 'result'
} as const;

export interface ConnectionEndpoint {
  nodeId: string;
  port: string;
}

export interface ConnectionRequest {
  from: ConnectionEndpoint;
  to: ConnectionEndpoint;
}

export type ConnectionErrorCode =
  | 'missing_node'
  | 'self'
  | 'port_mismatch'
  | 'duplicate'
  | 'prompt_occupied';

export type ConnectionCheck =
  | { ok: true; kind: EdgeKind }
  | { ok: false; code: ConnectionErrorCode; message: string };

export function getNode(doc: ProjectDocument, nodeId: string): CanvasNode | undefined {
  return doc.nodes.find((node) => node.id === nodeId);
}

/**
 * 校验用户手动建立的连接。只允许三类连接：
 * - prompt.prompt -> generator.prompt（每个生成节点最多 1 条）
 * - image.image | folder-ref.refs -> generator.references（可多条）
 * - generator.result -> image.image（结果边，通常由程序创建）
 *
 * PhotoCraft 版本子节点的 `edit` 边不属于手动连接，由 `buildEditEdge` 创建。
 */
export function checkConnection(
  doc: ProjectDocument,
  conn: ConnectionRequest,
  opts?: { ignoreEdgeId?: string }
): ConnectionCheck {
  const fromNode = getNode(doc, conn.from.nodeId);
  const toNode = getNode(doc, conn.to.nodeId);
  if (!fromNode || !toNode) {
    return { ok: false, code: 'missing_node', message: '连接的节点不存在' };
  }
  if (fromNode.id === toNode.id) {
    return { ok: false, code: 'self', message: '不能把节点连接到自身' };
  }

  let kind: EdgeKind | null = null;
  if (fromNode.type === 'prompt' && conn.from.port === PORTS.promptOut) {
    if (toNode.type === 'generator' && conn.to.port === PORTS.generatorPrompt) {
      kind = 'prompt';
    }
  } else if (
    (fromNode.type === 'image' && conn.from.port === PORTS.imageOut) ||
    (fromNode.type === 'folder-ref' && conn.from.port === PORTS.refsOut)
  ) {
    if (toNode.type === 'generator' && conn.to.port === PORTS.generatorReferences) {
      kind = 'references';
    }
  } else if (fromNode.type === 'generator' && conn.from.port === PORTS.generatorResult) {
    if (toNode.type === 'image' && conn.to.port === PORTS.imageIn) {
      kind = 'result';
    }
  }
  if (!kind) {
    return { ok: false, code: 'port_mismatch', message: '这两个端口不能连接' };
  }

  const existing = doc.edges.filter((edge) => edge.id !== opts?.ignoreEdgeId);
  if (kind === 'prompt') {
    const occupied = existing.some((edge) => edge.kind === 'prompt' && edge.to.nodeId === toNode.id);
    if (occupied) {
      return { ok: false, code: 'prompt_occupied', message: '生成节点已经有提示词连线，先断开或替换' };
    }
  }
  const duplicate = existing.some(
    (edge) =>
      edge.kind === kind &&
      edge.from.nodeId === conn.from.nodeId &&
      edge.from.port === conn.from.port &&
      edge.to.nodeId === conn.to.nodeId &&
      edge.to.port === conn.to.port
  );
  if (duplicate) {
    return { ok: false, code: 'duplicate', message: '这条连线已经存在' };
  }
  return { ok: true, kind };
}

export function buildEdge(conn: ConnectionRequest, kind: EdgeKind, id?: string): CanvasEdge {
  return {
    id: id ?? newEdgeId(),
    kind,
    from: { nodeId: conn.from.nodeId, port: conn.from.port },
    to: { nodeId: conn.to.nodeId, port: conn.to.port }
  };
}

export function buildPromptEdge(promptNodeId: string, generatorNodeId: string, id?: string): CanvasEdge {
  return buildEdge(
    { from: { nodeId: promptNodeId, port: PORTS.promptOut }, to: { nodeId: generatorNodeId, port: PORTS.generatorPrompt } },
    'prompt',
    id
  );
}

export function buildReferenceEdge(sourceNode: CanvasNode, generatorNodeId: string, id?: string): CanvasEdge {
  const port = sourceNode.type === 'folder-ref' ? PORTS.refsOut : PORTS.imageOut;
  return buildEdge(
    { from: { nodeId: sourceNode.id, port }, to: { nodeId: generatorNodeId, port: PORTS.generatorReferences } },
    'references',
    id
  );
}

export function buildResultEdge(generatorNodeId: string, imageNodeId: string, id?: string): CanvasEdge {
  return buildEdge(
    { from: { nodeId: generatorNodeId, port: PORTS.generatorResult }, to: { nodeId: imageNodeId, port: PORTS.imageIn } },
    'result',
    id
  );
}

export function buildEditEdge(sourceImageNodeId: string, childImageNodeId: string, id?: string): CanvasEdge {
  return buildEdge(
    { from: { nodeId: sourceImageNodeId, port: PORTS.imageOut }, to: { nodeId: childImageNodeId, port: PORTS.imageIn } },
    'edit',
    id
  );
}
