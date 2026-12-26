import { useCallback, useEffect, useState } from 'react';
import { History, Plus, RotateCcw } from 'lucide-react';
import type { ProjectBackup } from '../../../../shared/api';
import { t, type MessageKey } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { formatBytes, formatTime } from '../../lib/format';
import { Modal } from '../../components/Modal';
import { Badge, Button, Spinner } from '../../components/primitives';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';

export function BackupsDialog({ open, projectId, onClose }: { open: boolean; projectId: string | null; onClose: () => void }) {
  const [backups, setBackups] = useState<ProjectBackup[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useUiStore((state) => state.toast);
  const confirm = useUiStore((state) => state.confirm);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      setBackups(await api.projectsBackups(projectId));
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [projectId, toast]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const backupNow = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      setBackups(await api.projectsBackupNow(projectId));
      toast(t('dialog.backupCreated'), 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const restore = async (backup: ProjectBackup) => {
    const result = await confirm({
      title: t('dialog.backupRestoreConfirmTitle'),
      message: t('dialog.backupRestoreConfirmMessage', { time: formatTime(backup.createdAt) }),
      confirmLabel: t('dialog.backupRestore'),
      tone: 'danger'
    });
    if (!result.confirmed) return;
    setBusy(true);
    try {
      await useWorkspaceStore.getState().restoreBackup(backup.id);
      toast(t('dialog.backupRestored'), 'success');
      onClose();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('dialog.backupsTitle')}
      onClose={onClose}
      width={580}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button variant="primary" icon={<Plus className="h-3.5 w-3.5" />} loading={busy} onClick={() => void backupNow()}>
            {t('dialog.backupNow')}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[12px] leading-relaxed text-ink2">{t('dialog.backupsHint')}</p>
      {loading ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} />
        </div>
      ) : backups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line2 bg-panel2/50 px-4 py-8 text-center text-[12.5px] text-ink3">{t('dialog.backupsEmpty')}</div>
      ) : (
        <div className="flex flex-col gap-2">
          {backups.map((backup, index) => (
            <div key={backup.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-panel px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-panel2 text-ink3">
                  <History className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                    {formatTime(backup.createdAt)}
                    <Badge tone={backup.reason === 'manual' ? 'accent' : 'neutral'}>{t(`dialog.backupReason.${backup.reason === 'manual' ? 'manual' : 'auto'}` as MessageKey)}</Badge>
                    {index === 0 && <Badge tone="info">最新</Badge>}
                  </div>
                  <div className="truncate text-[11px] text-ink3">
                    {backup.name} · {t('dialog.backupNodes', { count: backup.nodeCount })} · {formatBytes(backup.sizeBytes)}
                  </div>
                </div>
              </div>
              <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3 w-3" />} disabled={busy} onClick={() => void restore(backup)}>
                {t('dialog.backupRestore')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
