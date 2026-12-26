import { memo } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { CloudDownload, Copy, Download, Image as ImageIcon, Paintbrush, Trash2 } from 'lucide-react';
import { resolveImageRef, type ImageNode } from '@canvas/canvas-core';
import { t, type MessageKey } from '../../../i18n';
import { imageVersionBadge } from '../../../lib/imageVersions';
import { Badge, Spinner } from '../../../components/primitives';
import { AssetImage, MissingMedia, useAssetEntry } from '../../assets/AssetImage';
import { deleteImageNode, duplicateImageNode, saveImageNodeAs } from '../../assets/useImageNodeActions';
import { useFolderEntry } from '../../folders/useFolderEntries';
import { usePhotoCraftActions, useSessionForNode } from '../../photocraft/usePhotoCraft';
import { useUiStore } from '../../../stores/ui';
import { useWorkspaceStore } from '../../../stores/workspace';
import type { CanvasRFNode } from './types';

/** 图片节点：显示素材当前版本，保留 PhotoCraft 版本链，原图永不被覆盖。 */
export const ImageNodeView = memo(function ImageNodeView({ id, data, selected }: NodeProps<CanvasRFNode>) {
  const node = data.doc as ImageNode;
  const resizeNode = useWorkspaceStore((state) => state.resizeNode);
  const { edit, pull, busy } = usePhotoCraftActions();
  const session = useSessionForNode(id, node.data.editSessionId ?? null);
  const openLightbox = useUiStore((state) => state.openLightbox);
  const ref = resolveImageRef(node);
  const assetEntry = useAssetEntry(ref?.kind === 'asset' ? ref.assetId : null);
  const folderEntry = useFolderEntry(ref?.kind === 'folder' ? ref.folderId : null, ref?.kind === 'folder' ? ref.relPath : null);

  const badge = imageVersionBadge(node);
  const totalVersions = badge.total;
  const currentVersion = node.data.currentVersion;
  const versionLabel = badge.label;
  const originLabel = t(`node.image.origin.${node.data.origin}` as MessageKey);
  const busyKind = busy[id] ?? null;
  const fullUrl = ref?.kind === 'asset' ? (assetEntry?.missing ? undefined : assetEntry?.url) : ref?.kind === 'folder' ? folderEntry?.fileUrl || undefined : undefined;

  const openPreview = () => {
    if (!fullUrl) return;
    openLightbox({ url: fullUrl, title: `${node.data.displayName ?? originLabel} · ${versionLabel}` });
  };
  const isEditChildBase = node.data.origin === 'photocraft-edit' && currentVersion === 0;

  return (
    <>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={160}
        minHeight={120}
        onResizeEnd={(_event, params) => resizeNode(id, params.width, params.height)}
      />
      <div className="node-card" data-node-type="image">
        <div className="node-header">
          <span className="node-type-dot" style={{ background: 'var(--node-image)' }} />
          <ImageIcon className="h-3.5 w-3.5" style={{ color: 'var(--node-image)' }} />
          <span className="truncate">{originLabel}</span>
          {totalVersions > 1 && (
            <Badge tone="info" className="flex-none">
              {versionLabel} · {currentVersion + 1}/{totalVersions}
            </Badge>
          )}
          {session && (
            <Badge
              tone={session.mode === 'managed' ? 'accent' : 'warn'}
              className="ml-auto flex-none"
              title={session.mode === 'managed' ? t('inspector.sessionMode.managed') : t('inspector.sessionMode.degraded')}
            >
              PC
            </Badge>
          )}
        </div>

        <div className="node-action-bar">
          <button
            type="button"
            className="node-icon-btn nodrag"
            title={t('node.image.edit')}
            aria-label={t('node.image.edit')}
            disabled={busyKind !== null}
            onClick={(event) => {
              event.stopPropagation();
              void edit(node);
            }}
          >
            {busyKind === 'edit' ? <Spinner size={13} /> : <Paintbrush className="h-3.5 w-3.5" />}
          </button>
          {session && (
            <button
              type="button"
              className="node-icon-btn nodrag"
              title={t('node.image.pull')}
              aria-label={t('node.image.pull')}
              disabled={busyKind !== null}
              onClick={(event) => {
                event.stopPropagation();
                void pull(node);
              }}
            >
              {busyKind === 'pull' ? <Spinner size={13} /> : <CloudDownload className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            className="node-icon-btn nodrag"
            title={t('node.image.saveAs')}
            aria-label={t('node.image.saveAs')}
            onClick={(event) => {
              event.stopPropagation();
              void saveImageNodeAs(node);
            }}
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="node-icon-btn nodrag"
            title={t('node.image.duplicate')}
            aria-label={t('node.image.duplicate')}
            onClick={(event) => {
              event.stopPropagation();
              duplicateImageNode(id);
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="node-icon-btn danger nodrag"
            title={t('node.image.delete')}
            aria-label={t('node.image.delete')}
            onClick={(event) => {
              event.stopPropagation();
              deleteImageNode(id);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden bg-panel2 nodrag" onDoubleClick={openPreview}>
          {ref?.kind === 'asset' && (
            <AssetImage
              assetId={ref.assetId}
              variant="thumb"
              alt={node.data.displayName ?? originLabel}
              className="h-full w-full object-contain"
            />
          )}
          {ref?.kind === 'folder' &&
            (folderEntry === undefined ? (
              <div className="flex h-full w-full items-center justify-center bg-panel2 text-ink3">
                <Spinner size={18} />
              </div>
            ) : folderEntry === null ? (
              <MissingMedia label={t('node.image.missingFile')} hint={t('node.image.missingFileHint')} />
            ) : (
              <img
                src={folderEntry.thumbUrl ?? folderEntry.fileUrl}
                alt={node.data.displayName ?? ''}
                draggable={false}
                loading="lazy"
                className="h-full w-full object-contain"
              />
            ))}
          {!ref && <MissingMedia label={t('node.image.missingAsset')} hint={t('node.image.missingAssetHint')} />}
          {(currentVersion > 0 || isEditChildBase) && (
            <div className="pointer-events-none absolute right-1.5 bottom-1.5">
              <Badge tone="info" className="shadow-sm">
                {currentVersion === 0 ? (node.data.displayName ?? versionLabel) : versionLabel}
              </Badge>
            </div>
          )}
        </div>

        <div className="flex flex-none items-center justify-between gap-2 px-2.5 py-1.5 text-[10.5px] text-ink3">
          <span className="truncate">{node.data.displayName ?? originLabel}</span>
          {node.data.naturalWidth && node.data.naturalHeight ? (
            <span className="flex-none">
              {node.data.naturalWidth}×{node.data.naturalHeight}
            </span>
          ) : null}
        </div>
        <Handle type="target" position={Position.Left} id="image" style={{ borderColor: 'var(--node-image)' }} />
        <Handle type="source" position={Position.Right} id="image" style={{ borderColor: 'var(--node-image)' }} />
      </div>
    </>
  );
});
