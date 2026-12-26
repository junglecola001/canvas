import { Download, Settings2 } from 'lucide-react';
import { resolveImageRef } from '@canvas/canvas-core';
import { t } from '../../i18n';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/primitives';
import { saveImageNodeAs } from '../assets/useImageNodeActions';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

/** 未安装 / 路径无效 / 版本不兼容时的引导弹层：去设置选择路径，或先另存图片。 */
export function PhotoCraftGuide() {
  const guide = useUiStore((state) => state.photoCraftGuide);
  const close = useUiStore((state) => state.closePhotoCraftGuide);
  const openSettings = useUiStore((state) => state.openSettings);
  const selectedNodeIds = useWorkspaceStore((state) => state.selectedNodeIds);
  const doc = useWorkspaceStore((state) => state.doc);
  if (!guide) return null;

  const selectedImage = selectedNodeIds.length === 1 ? doc?.nodes.find((node) => node.id === selectedNodeIds[0] && node.type === 'image') : undefined;
  const body =
    guide.code === 'photocraft_not_installed'
      ? t('photoCraft.guideNotInstalled')
      : guide.code === 'photocraft_incompatible'
        ? t('photoCraft.guideIncompatible')
        : t('photoCraft.guideInvalid');

  return (
    <Modal
      open
      title={t('photoCraft.guideTitle')}
      onClose={close}
      width={480}
      closeOnBackdrop={false}
      footer={
        <>
          {selectedImage && selectedImage.type === 'image' && (
            <Button
              variant="secondary"
              icon={<Download className="h-3.5 w-3.5" />}
              onClick={() => {
                if (resolveImageRef(selectedImage)) void saveImageNodeAs(selectedImage);
              }}
            >
              {t('photoCraft.guideSaveAs')}
            </Button>
          )}
          <Button variant="secondary" onClick={close}>
            {t('photoCraft.guideClose')}
          </Button>
          <Button
            variant="primary"
            icon={<Settings2 className="h-3.5 w-3.5" />}
            onClick={() => {
              close();
              openSettings('photocraft');
            }}
          >
            {t('photoCraft.guideOpenSettings')}
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-ink2">{body}</p>
      {guide.message && <p className="mt-2 rounded-lg bg-panel2 px-3 py-2 text-[12px] leading-relaxed break-words text-ink3">{guide.message}</p>}
      <p className="mt-3 text-[11.5px] leading-relaxed text-ink3">{t('settings.photocraft.note')}</p>
    </Modal>
  );
}
