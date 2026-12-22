import { useEffect, useRef, useState } from 'react';
import { Button, ConfirmDialog, Drawer, useI18n, useToast } from '@mg/ui';
import { gatewayApi, isRedrivableDelivery, type MessageDeliveryGroup } from '../../api/chat';
import { hubApi } from '../../api';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import { collectorApi } from '../../api/mail';
import { AuditDetailContent } from './AuditDetailSections';
import {
  messageDetailTitle,
  type AuditDetailResponse,
  type DetailTarget,
} from './audit-detail-model';
export interface AuditDetailDrawerProps {
  group: MessageDeliveryGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (auditId: string) => void;
  onRefresh: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  const [detail, setDetail] = useState<AuditDetailResponse | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(Boolean(auditId));
  const [error, setError] = useState<string | null>(null);
  const [revealOriginal, setRevealOriginal] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [mailBusy, setMailBusy] = useState<'retry' | 'purge' | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);

  const [revision, setRevision] = useState(0);
  const refreshTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    };
  }, []);

  const scheduleDetailRefresh = () => {
    if (!auditId || !open) return;
    if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      setRevision((value) => value + 1);
    }, 150);
  };

  useServerEvent('delivery.changed', scheduleDetailRefresh, Boolean(open && auditId));
  useServerEvent('outbox.changed', scheduleDetailRefresh, Boolean(open && auditId));
  useServerReconnect(scheduleDetailRefresh, Boolean(open && auditId));

  useEffect(() => {
    if (!auditId) return;
    let active = true;
    void hubApi
      .getAudit(auditId)
      .then((response) => {
        if (!active) return;
        setDetail(response);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) setError(t('hub.audits.detailLoadFailed', { message: errorMessage(err) }));
      })
      .finally(() => {
        if (active) setLoadingAudit(false);
      });
    return () => {
      active = false;
    };
  }, [auditId, revision, t]);

  const handleRetryTarget = async (target: DetailTarget) => {
    if (!isRedrivableDelivery(target.status)) return;
    setRetryingId(target.id);
    try {
      if (target.source === 'gateway' && group.audit) {
        const result = await hubApi.retryAuditDelivery(group.audit.id, target.id);
        if (!result.ok) {
          toast.notify({
            tone: 'error',
            title: t('gateway.error.requestFailed', { message: result.error ?? target.id }),
          });
          return;
        }
        toast.notify({ tone: 'success', title: t('hub.audits.detail.retrySuccess') });
      } else {
        await gatewayApi.redriveDelivery(target.id);
        toast.notify({ tone: 'success', title: t('gateway.deliveries.redriveSingleToast') });
      }
      onRefresh();
      if (auditId) setRevision((value) => value + 1);
    } catch (err: unknown) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', { message: errorMessage(err) }),
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryMail = async () => {
    const mail = group.mail;
    if (!mail || !mail.retryable) return;
    setMailBusy('retry');
    try {
      await collectorApi.retryOutboxEntry(mail.id);
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: 1 }),
      });
      onRefresh();
      if (auditId) setRevision((value) => value + 1);
    } catch (err: unknown) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.retryFailed', { message: errorMessage(err) }),
      });
    } finally {
      setMailBusy(null);
    }
  };

  const handlePurgeMail = async () => {
    const mail = group.mail;
    if (!mail || !mail.purgeable) return;
    setMailBusy('purge');
    try {
      const result = await collectorApi.purgeOutbox({ ids: [mail.id] });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.purged', { count: result.purgedCount }),
      });
      setConfirmPurge(false);
      onRefresh();
      if (auditId) setRevision((value) => value + 1);
    } catch (err: unknown) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.purgeFailed', { message: errorMessage(err) }),
      });
    } finally {
      setMailBusy(null);
    }
  };

  const canImport = Boolean(group.audit && group.audit.status !== 'deduplicated');

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            setRevealOriginal(false);
            setConfirmPurge(false);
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
          retryingId={retryingId}
          mailBusy={mailBusy}
          onRetryTarget={(target) => {
            void handleRetryTarget(target);
          }}
          onRetryMail={() => {
            void handleRetryMail();
          }}
          onPurgeMail={() => setConfirmPurge(true)}
        />
      </Drawer>
      {group.mail ? (
        <ConfirmDialog
          open={confirmPurge}
          onOpenChange={setConfirmPurge}
          title={t('collector.logs.outbox.purgeConfirmTitle')}
          description={t('collector.logs.outbox.purgeConfirmDesc', { count: 1 })}
          confirmLabel={t('collector.logs.outbox.purge')}
          variant="danger"
          loading={mailBusy === 'purge'}
          onConfirm={handlePurgeMail}
        />
      ) : null}
    </>
  );
}
