import { z } from 'zod';

/** 文档 schema 版本。修改结构时递增，并在 migrate.ts 里追加迁移函数。 */
export const SCHEMA_VERSION = 1 as const;

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

export const VIEWPORT_DEFAULT = { x: 0, y: 0, zoom: 1 } as const;

export const promptOriginSchema = z
  .object({
    kind: z.enum(['pack', 'custom', 'import']),
    packId: z.string().max(120).optional(),
    promptId: z.string().max(120).optional()
  })
  .strict();

export const promptNodeDataSchema = z
  .object({
    text: z.string().max(8000),
    origin: promptOriginSchema.optional()
  })
  .strict();

export const folderRefNodeDataSchema = z
  .object({
    folderId: z.string().min(1).max(80),
    selectedPaths: z.array(z.string().max(1024)).max(5000),
    recursive: z.boolean().optional()
  })
  .strict();

export const imageVersionSourceSchema = z.enum(['photocraft-sync', 'photocraft-pull', 'manual', 'generated']);

export const imageVersionSchema = z
  .object({
    id: z.string().min(1).max(80),
    assetId: z.string().min(1).max(160),
    createdAt: z.string().max(40),
    source: imageVersionSourceSchema.optional(),
    sessionId: z.string().max(80).optional(),
    label: z.string().max(160).optional()
  })
  .strict();

export const localImageRefSchema = z
  .object({
    folderId: z.string().min(1).max(80),
    relPath: z.string().min(1).max(1024)
  })
  .strict();

/**
 * image 节点：
 * - `assetId` 是节点的“原始素材”；`versions` 里按时间顺序保存 PhotoCraft 产生的新版本；
 * - `currentVersion === 0` 表示显示原始素材，`currentVersion === k` 表示显示 `versions[k - 1]`；
 * - 来自本地文件夹的单图节点不复制文件，而是带 `localRef`，此时 `assetId` 为 null。
 */
export const imageNodeDataSchema = z
  .object({
    assetId: z.string().min(1).max(160).nullable().optional(),
    localRef: localImageRefSchema.nullable().optional(),
    origin: z.enum(['upload', 'generated', 'photocraft-edit', 'folder-file']),
    generationId: z.string().max(80).nullable().optional(),
    derivedFromAssetId: z.string().min(1).max(160).nullable().optional(),
    sourceNodeId: z.string().max(80).nullable().optional(),
    editSessionId: z.string().max(80).nullable().optional(),
    versions: z.array(imageVersionSchema).max(500),
    currentVersion: z.number().int().min(0),
    naturalWidth: z.number().int().positive().nullable().optional(),
    naturalHeight: z.number().int().positive().nullable().optional(),
    displayName: z.string().max(300).nullable().optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.assetId && !value.localRef) {
      ctx.addIssue({ code: 'custom', message: 'image 节点必须包含 assetId 或 localRef' });
    }
    if (value.currentVersion > value.versions.length) {
      ctx.addIssue({ code: 'custom', message: 'currentVersion 超出范围' });
    }
  });

export const generatorParamsSchema = z.object({
  size: z.string().max(40).optional(),
  n: z.number().int().min(1).max(8).optional(),
  quality: z.string().max(40).optional()
});

export const generatorNodeDataSchema = z
  .object({
    promptMode: z.enum(['connected', 'inline']),
    inlinePrompt: z.string().max(8000),
    providerId: z.string().max(80).nullable(),
    model: z.string().max(120),
    params: generatorParamsSchema
  })
  .strict();

const nodeBaseShape = {
  id: z.string().min(1).max(80),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(80).max(4000),
  height: z.number().finite().min(60).max(4000)
};

export const promptNodeSchema = z
  .object({ ...nodeBaseShape, type: z.literal('prompt'), data: promptNodeDataSchema })
  .strict();
export const folderRefNodeSchema = z
  .object({ ...nodeBaseShape, type: z.literal('folder-ref'), data: folderRefNodeDataSchema })
  .strict();
export const imageNodeSchema = z.object({ ...nodeBaseShape, type: z.literal('image'), data: imageNodeDataSchema }).strict();
export const generatorNodeSchema = z
  .object({ ...nodeBaseShape, type: z.literal('generator'), data: generatorNodeDataSchema })
  .strict();

export const canvasNodeSchema = z.discriminatedUnion('type', [
  promptNodeSchema,
  folderRefNodeSchema,
  imageNodeSchema,
  generatorNodeSchema
]);

export const edgeKindSchema = z.enum(['prompt', 'references', 'result', 'edit']);

export const edgeEndpointSchema = z
  .object({
    nodeId: z.string().min(1).max(80),
    port: z.string().min(1).max(24)
  })
  .strict();

export const canvasEdgeSchema = z
  .object({
    id: z.string().min(1).max(80),
    kind: edgeKindSchema,
    from: edgeEndpointSchema,
    to: edgeEndpointSchema
  })
  .strict();

export const viewportSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    zoom: z.number().finite().min(MIN_ZOOM).max(MAX_ZOOM)
  })
  .strict();

export const projectDocumentSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    id: z.string().min(1).max(80),
    name: z.string().min(1).max(120),
    createdAt: z.string().max(40),
    updatedAt: z.string().max(40),
    viewport: viewportSchema,
    nodes: z.array(canvasNodeSchema).max(5000),
    edges: z.array(canvasEdgeSchema).max(10000)
  })
  .strict()
  .superRefine((doc, ctx) => {
    const nodeIds = new Set<string>();
    for (const node of doc.nodes) {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({ code: 'custom', message: `节点 id 重复：${node.id}` });
      }
      nodeIds.add(node.id);
    }
    const edgeIds = new Set<string>();
    const promptEdgesByGenerator = new Map<string, number>();
    for (const edge of doc.edges) {
      if (edgeIds.has(edge.id)) {
        ctx.addIssue({ code: 'custom', message: `连线 id 重复：${edge.id}` });
      }
      edgeIds.add(edge.id);
      if (!nodeIds.has(edge.from.nodeId) || !nodeIds.has(edge.to.nodeId)) {
        ctx.addIssue({ code: 'custom', message: `连线 ${edge.id} 引用了不存在的节点` });
      }
      if (edge.kind === 'prompt') {
        const count = (promptEdgesByGenerator.get(edge.to.nodeId) ?? 0) + 1;
        promptEdgesByGenerator.set(edge.to.nodeId, count);
        if (count > 1) {
          ctx.addIssue({ code: 'custom', message: `生成节点 ${edge.to.nodeId} 只能有一条提示词连线` });
        }
      }
    }
  });

export type PromptOrigin = z.infer<typeof promptOriginSchema>;
export type PromptNodeData = z.infer<typeof promptNodeDataSchema>;
export type FolderRefNodeData = z.infer<typeof folderRefNodeDataSchema>;
export type ImageVersion = z.infer<typeof imageVersionSchema>;
export type LocalImageRef = z.infer<typeof localImageRefSchema>;
export type ImageNodeData = z.infer<typeof imageNodeDataSchema>;
export type GeneratorParams = z.infer<typeof generatorParamsSchema>;
export type GeneratorNodeData = z.infer<typeof generatorNodeDataSchema>;
export type PromptNode = z.infer<typeof promptNodeSchema>;
export type FolderRefNode = z.infer<typeof folderRefNodeSchema>;
export type ImageNode = z.infer<typeof imageNodeSchema>;
export type GeneratorNode = z.infer<typeof generatorNodeSchema>;
export type CanvasNode = z.infer<typeof canvasNodeSchema>;
export type EdgeKind = z.infer<typeof edgeKindSchema>;
export type EdgeEndpoint = z.infer<typeof edgeEndpointSchema>;
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>;
export type Viewport = z.infer<typeof viewportSchema>;
export type ProjectDocument = z.infer<typeof projectDocumentSchema>;
