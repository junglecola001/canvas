import { memo, useRef } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { Type } from 'lucide-react';
import type { ProjectDocument, PromptNode } from '@canvas/canvas-core';
import { useLibraryStore } from '../../../stores/library';
import { useWorkspaceStore } from '../../../stores/workspace';
import { t } from '../../../i18n';
import type { CanvasRFNode } from './types';

/** 提示词卡片：可编辑副本，不反写提示词库。 */
export const PromptNodeView = memo(function PromptNodeView({ id, data, selected }: NodeProps<CanvasRFNode>) {
  const node = data.doc as PromptNode;
  const beforeRef = useRef<ProjectDocument | null>(null);
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const commitSnapshot = useWorkspaceStore((state) => state.commitSnapshot);
  const resizeNode = useWorkspaceStore((state) => state.resizeNode);
  const packs = useLibraryStore((state) => state.promptLibrary.packs);

  const origin = node.data.origin;
  let sourceLabel = '';
  if (origin?.kind === 'pack' && origin.packId) {
    const pack = packs.find((item) => item.id === origin.packId);
    sourceLabel = t('node.prompt.origin.pack', { pack: pack?.name ?? origin.packId });
  } else if (origin?.kind === 'custom') {
    sourceLabel = t('node.prompt.origin.custom');
  } else if (origin?.kind === 'import') {
    sourceLabel = t('node.prompt.origin.import');
  }

  return (
    <>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={220}
        minHeight={130}
        onResizeEnd={(_event, params) => resizeNode(id, params.width, params.height)}
      />
      <div className="node-card" data-node-type="prompt" style={{ ['--node-color' as string]: 'var(--node-prompt)' }}>
        <div className="node-header">
          <span className="node-type-dot" style={{ background: 'var(--node-prompt)' }} />
          <Type className="h-3.5 w-3.5" style={{ color: 'var(--node-prompt)' }} />
          <span>{t('node.prompt.type')}</span>
          {sourceLabel && <span className="ml-auto max-w-[55%] truncate text-[10.5px] font-normal text-ink3">{sourceLabel}</span>}
        </div>
        <div className="min-h-0 flex-1 px-2 pb-2">
          <textarea
            className="node-field nodrag nowheel h-full"
            style={{ resize: 'none' }}
            value={node.data.text}
            placeholder={t('node.prompt.placeholder')}
            spellCheck={false}
            aria-label={t('node.prompt.type')}
            onFocus={() => {
              beforeRef.current = useWorkspaceStore.getState().doc;
            }}
            onChange={(event) => {
              const value = event.target.value;
              updateNodeData(id, 'prompt', (current) => ({ ...current, text: value }), '修改提示词', { history: false });
            }}
            onBlur={() => {
              commitSnapshot('修改提示词', beforeRef.current);
              beforeRef.current = null;
            }}
          />
        </div>
        <Handle type="source" position={Position.Right} id="prompt" style={{ borderColor: 'var(--node-prompt)' }} />
      </div>
    </>
  );
});
