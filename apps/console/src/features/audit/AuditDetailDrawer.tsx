import type { MessageDeliveryGroup } from '@mg/shared/contracts';
import { api, isRedrivableDelivery } from '../../api';
import { useState } from 'react';
import { Button, ConfirmDialog, Drawer, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { RotateCcw } from 'lucide-react';
import { AuditDetailContent } from './AuditDetailSections';
import { messageDetailTitle, resolveImapReplayRef, type DetailTarget } from './audit-detail-model';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';
import { useConfirmAction } from '../../shared/use-confirm-action';
import { useDebouncedServerRefresh } from '../../shared/use-debounced-server-refresh';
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
  const mailId = group.mail?.id ?? null;
  const [revealOriginal, setRevealOriginal] = useState(false);
  const retryTargetAction = useKeyedAction<string>();

  const detailResource = useAsyncResource(() => api.audits.get(auditId ?? ''), {
    enabled: Boolean(open && auditId),
    key: auditId ?? '',
    onError: (err) => t('hub.audits.detailLoadFailed', { message: errorMessage(err) }),
  });
  const reloadDetail = detailResource.reload;
  const outboxDetailResource = useAsyncResource(() => api.mail.getOutboxEntry(mailId ?? ''), {
    enabled: Boolean(open && mailId && !auditId),
    key: mailId ?? '',
  });
  const reloadOutboxDetail = outboxDetailResource.reload;

  useDebouncedServerRefresh(
    () => {
      if (auditId) void reloadDetail({ silent: true });
      if (mailId && !auditId) void reloadOutboxDetail({ silent: true });
    },
    {
      events: ['delivery.changed', 'outbox.changed'],
      enabled: Boolean(open && (auditId || mailId)),
    },
  );
  const detail = detailResource.data ?? null;
  const outboxDetail = outboxDetailResource.data?.detail ?? null;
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

  const imapRef = resolveImapReplayRef(group, detail?.audit ?? null);
  const replayImapAction = useFormSubmission<[], void>({
    allowCleanSubmit: true,
    onSubmit: async () => {
      if (!imapRef) return;
      await api.mail.replayFromImap({
        ...imapRef,
        ...(group.eventId ? { sourceEventId: group.eventId } : {}),
      });
      toast.notify({
        tone: 'success',
        title: t('hub.audits.replayFromImapQueued'),
      });
      onRefresh();
      onOpenChange(false);
    },
    onError: (err) => {
      const message = t('hub.audits.replayFromImapFailed', { message: errorMessage(err) });
      toast.notify({ tone: 'error', title: message });
      return message;
    },
  });

  const canImport = Boolean(group.audit && group.audit.status !== 'deduplicated');

  return (
    <>
      <Drawer
        open={open}
        saving={replayImapAction.submitting}
        footerError={replayImapAction.error}
        onOpenChange={(next) => {
          if (!next) {
            setRevealOriginal(false);
            replayImapAction.setError(null);
            purgeConfirm.cancel();
          }
          onOpenChange(next);
        }}
        title={messageDetailTitle(group, t)}
        footer={
          imapRef || canImport ? (
            <>
              {imapRef ? (
                <Button
                  variant="outline"
                  loading={replayImapAction.submitting}
                  leadingIcon={<RotateCcw className="size-3.5" aria-hidden="true" />}
                  onClick={() => {
                    void replayImapAction.submit();
                  }}
                >
                  {t('hub.audits.replayFromImap')}
                </Button>
              ) : null}
              {canImport ? (
                <Button
                  variant="primary"
                  disabled={replayImapAction.submitting}
                  onClick={() => {
                    if (group.audit) onImport(group.audit.id);
                  }}
                >
                  {t('hub.audits.importToDryRun')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        <AuditDetailContent
          group={group}
          audit={detail?.audit ?? null}
          outboxDetail={outboxDetail}
          outboxLoading={outboxDetailResource.loading}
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
