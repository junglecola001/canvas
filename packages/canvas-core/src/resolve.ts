import { resolveImageRef } from './commands';
import { getNode } from './connections';
import type { ProjectDocument } from './schema';

export type GenerationReferenceInput =
  | { kind: 'asset'; assetId: string }
  | { kind: 'folder'; folderId: string; relPath: string };

export interface ResolvedGeneratorInputs {
  prompt: string;
  promptSource: 'connected' | 'inline' | 'none';
  promptNodeId: string | null;
  references: GenerationReferenceInput[];
  issues: Array<'missing_prompt' | 'missing_references'>;
  /** 未勾选任何图片的文件夹节点 id（生成时会给出明确提示）。 */
  emptyFolderNodeIds: string[];
}

/**
 * 解析生成节点当前的输入：提示词与参考图集合。
 * 规则与连线约束一致：prompt 端口最多 1 条边；references 端口可多条并集；按素材/路径去重。
 */
export function resolveGeneratorInputs(doc: ProjectDocument, generatorNodeId: string): ResolvedGeneratorInputs {
  const generator = getNode(doc, generatorNodeId);
  if (!generator || generator.type !== 'generator') {
    return {
      prompt: '',
      promptSource: 'none',
      promptNodeId: null,
      references: [],
      issues: ['missing_prompt'],
      emptyFolderNodeIds: []
    };
  }

  let prompt = '';
  let promptSource: ResolvedGeneratorInputs['promptSource'] = 'none';
  let promptNodeId: string | null = null;
  const promptEdge = doc.edges.find((edge) => edge.kind === 'prompt' && edge.to.nodeId === generatorNodeId);
  if (generator.data.promptMode === 'connected' && promptEdge) {
    const source = getNode(doc, promptEdge.from.nodeId);
    if (source && source.type === 'prompt') {
      prompt = source.data.text;
      promptSource = 'connected';
      promptNodeId = source.id;
    }
  }
  if (!prompt.trim()) {
    prompt = generator.data.inlinePrompt;
    if (prompt.trim()) {
      promptSource = 'inline';
      promptNodeId = null;
    }
  }

  const references: GenerationReferenceInput[] = [];
  const seen = new Set<string>();
  const emptyFolderNodeIds: string[] = [];
  const push = (ref: GenerationReferenceInput) => {
    const key = ref.kind === 'asset' ? `asset:${ref.assetId}` : `folder:${ref.folderId}:${ref.relPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    references.push(ref);
  };

  for (const edge of doc.edges) {
    if (edge.kind !== 'references' || edge.to.nodeId !== generatorNodeId) continue;
    const source = getNode(doc, edge.from.nodeId);
    if (!source) continue;
    if (source.type === 'image') {
      const ref = resolveImageRef(source);
      if (ref?.kind === 'asset') push({ kind: 'asset', assetId: ref.assetId });
      else if (ref?.kind === 'folder') push({ kind: 'folder', folderId: ref.folderId, relPath: ref.relPath });
    } else if (source.type === 'folder-ref') {
      if (source.data.selectedPaths.length === 0) {
        emptyFolderNodeIds.push(source.id);
        continue;
      }
      for (const relPath of source.data.selectedPaths) {
        push({ kind: 'folder', folderId: source.data.folderId, relPath });
      }
    }
  }

  const issues: ResolvedGeneratorInputs['issues'] = [];
  if (!prompt.trim() && references.length === 0) issues.push('missing_prompt');
  if (emptyFolderNodeIds.length > 0 && references.length === 0) issues.push('missing_references');

  return { prompt: prompt.trim(), promptSource, promptNodeId, references, issues, emptyFolderNodeIds };
}

/** 生成节点在画布上应显示的简短状态。 */
export type GeneratorReadiness = 'ready' | 'no_provider' | 'no_model' | 'missing_prompt' | 'empty_references';

export function checkGeneratorReadiness(
  doc: ProjectDocument,
  generatorNodeId: string,
  providerId: string | null,
  model: string
): GeneratorReadiness {
  const inputs = resolveGeneratorInputs(doc, generatorNodeId);
  if (!providerId) return 'no_provider';
  if (!model.trim()) return 'no_model';
  if (inputs.issues.includes('missing_references')) return 'empty_references';
  if (inputs.issues.includes('missing_prompt')) return 'missing_prompt';
  return 'ready';
}
