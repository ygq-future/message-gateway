import type { MessageDeliveryGroup } from '@mg/shared/contracts';
import { api, isRedrivableDelivery } from '../../api';
import { useEffect, useRef, useState } from 'react';
import { Button, ConfirmDialog, Drawer, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import { AuditDetailContent } from './AuditDetailSections';
import { messageDetailTitle, type DetailTarget } from './audit-detail-model';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';
import { useConfirmAction } from '../../shared/use-confirm-action';
import { useKeyedAction } from '../../shared/use-keyed-action';
export interface AuditDetailDrawerProps {
  group: MessageDeliveryGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (auditId: string) => void;
  onRefresh: () => void;
}

export function AuditDetailDrawer({
  group,
  open,
  onOpenChange,
  onImport,
  onRefresh,
}: AuditDetailDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const auditId = group.audit?.id ?? null;
  const [revealOriginal, setRevealOriginal] = useState(false);
  const retryTargetAction = useKeyedAction<string>();

  const refreshTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!open && refreshTimer.current !== null) {
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
    }
    return () => {
      if (refreshTimer.current !== null) {
        window.clearTimeout(refreshTimer.current);
        refreshTimer.current = null;
      }
    };
  }, [open]);

  const detailResource = useAsyncResource(() => api.audits.get(auditId ?? ''), {
    enabled: Boolean(open && auditId),
    key: auditId ?? '',
    onError: (err) => t('hub.audits.detailLoadFailed', { message: errorMessage(err) }),
  });
  const reloadDetail = detailResource.reload;

  const scheduleDetailRefresh = () => {
    if (!auditId || !open) return;
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void reloadDetail({ silent: true });
    }, 150);
  };

  useServerEvent('delivery.changed', scheduleDetailRefresh, Boolean(open && auditId));
  useServerEvent('outbox.changed', scheduleDetailRefresh, Boolean(open && auditId));
  useServerReconnect(scheduleDetailRefresh, Boolean(open && auditId));
  const detail = detailResource.data ?? null;
  const loadingAudit = detailResource.loading;
  const error = detailResource.error;

  const handleRetryTarget = async (target: DetailTarget) => {
    if (!isRedrivableDelivery(target.status)) return;
    await retryTargetAction.run(target.id, async () => {
      try {
        if (target.source === 'gateway' && group.audit) {
          const result = await api.audits.retryDelivery(group.audit.id, target.id);
          if (!result.ok) {
            toast.notify({
              tone: 'error',
              title: t('gateway.error.requestFailed', { message: result.error ?? target.id }),
            });
            return;
          }
          toast.notify({ tone: 'success', title: t('hub.audits.detail.retrySuccess') });
        } else {
          await api.chat.redriveDelivery(target.id);
          toast.notify({ tone: 'success', title: t('gateway.deliveries.redriveSingleToast') });
        }
        onRefresh();
        if (auditId) void reloadDetail({ silent: true });
      } catch (err: unknown) {
        toast.notify({
          tone: 'error',
          title: t('gateway.error.requestFailed', { message: errorMessage(err) }),
        });
      }
    });
  };

  const retryMailAction = useFormSubmission<[], void>({
    allowCleanSubmit: true,
    onSubmit: async () => {
      const mail = group.mail;
      if (!mail || !mail.retryable) return;
      await api.mail.retryOutboxEntry(mail.id);
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: 1 }),
      });
      onRefresh();
      if (auditId) void reloadDetail({ silent: true });
    },
    onError: (err) => {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.retryFailed', { message: errorMessage(err) }),
      });
      return null;
    },
  });

  const purgeConfirm = useConfirmAction<string>({
    onConfirm: async (mailId) => {
      const result = await api.mail.purgeOutbox({ ids: [mailId] });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.purged', { count: result.purgedCount }),
      });
      onRefresh();
      if (auditId) void reloadDetail({ silent: true });
    },
    onError: (err) => {
      const msg = errorMessage(err);
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.purgeFailed', { message: msg }),
      });
      return msg;
    },
  });

  const mailBusy: 'retry' | 'purge' | null = purgeConfirm.busy
    ? 'purge'
    : retryMailAction.submitting
      ? 'retry'
      : null;

  const canImport = Boolean(group.audit && group.audit.status !== 'deduplicated');

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            setRevealOriginal(false);
            purgeConfirm.cancel();
          }
          onOpenChange(next);
        }}
        title={messageDetailTitle(group, t)}
        footer={
          canImport ? (
            <Button
              variant="primary"
              onClick={() => {
                if (group.audit) onImport(group.audit.id);
              }}
            >
              {t('hub.audits.importToDryRun')}
            </Button>
          ) : undefined
        }
      >
        <AuditDetailContent
          group={group}
          audit={detail?.audit ?? null}
          loadingAudit={loadingAudit}
          error={error}
          deliveryOutcome={detail?.deliveryOutcome ?? null}
          gatewayDeliveries={detail?.deliveries ?? []}
          revealOriginal={revealOriginal}
          onToggleReveal={() => setRevealOriginal((value) => !value)}
          retryingIds={retryTargetAction.pending}
          mailBusy={mailBusy}
          onRetryTarget={(target) => {
            void handleRetryTarget(target);
          }}
          onRetryMail={() => {
            void retryMailAction.submit();
          }}
          onPurgeMail={() => {
            if (group.mail?.purgeable) purgeConfirm.request(group.mail.id);
          }}
        />
      </Drawer>
      {group.mail ? (
        <ConfirmDialog
          open={purgeConfirm.target !== null}
          onOpenChange={(next) => {
            if (!next) purgeConfirm.cancel();
          }}
          title={t('collector.logs.outbox.purgeConfirmTitle')}
          description={t('collector.logs.outbox.purgeConfirmDesc', { count: 1 })}
          confirmLabel={t('collector.logs.outbox.purge')}
          variant="danger"
          loading={purgeConfirm.busy}
          onConfirm={async () => {
            await purgeConfirm.confirm();
          }}
        />
      ) : null}
    </>
  );
}
