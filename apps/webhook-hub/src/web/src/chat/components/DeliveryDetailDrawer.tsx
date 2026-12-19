import { Badge, Button, CodeBlock, Drawer, useI18n, type BadgeTone } from '@mg/ui';
import { RotateCcw } from 'lucide-react';
import { formatShortTimestamp, type DeliveryDetailResponse, type DeliveryJobStatus } from '../api';
import { DiagnosticBanner } from './DiagnosticBanner';

export interface DeliveryDetailDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: DeliveryDetailResponse | null;
  channelName: string | undefined;
  loading: boolean;
  redriving: boolean;
  statusTone: (status: DeliveryJobStatus) => BadgeTone;
  canRedrive: (status: DeliveryJobStatus) => boolean;
  onRedrive: (id: string) => void;
}

export function DeliveryDetailDrawer({
  open,
  onOpenChange,
  detail,
  channelName,
  loading,
  redriving,
  statusTone,
  canRedrive,
  onRedrive,
}: DeliveryDetailDrawerProps) {
  const { locale, t } = useI18n();

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('gateway.deliveries.drawerTitle')}
      description={channelName}
      footer={
        detail && canRedrive(detail.delivery.status) ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.action.close')}
            </Button>
            <Button
              variant="primary"
              loading={redriving}
              leadingIcon={<RotateCcw className="size-3.5" />}
              onClick={() => onRedrive(detail.delivery.id)}
            >
              {t('gateway.deliveries.redriveOne')}
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.action.close')}
          </Button>
        )
      }
    >
      {detail ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(detail.delivery.status)} dot>
              {t(`gateway.deliveries.status.${detail.delivery.status}`)}
            </Badge>
            <Badge tone="accent">
              {detail.delivery.providerType === 'qq_official'
                ? t('gateway.providers.type.qq_official')
                : t('gateway.providers.type.telegram')}
            </Badge>
            <Badge tone="neutral" mono>
              {detail.delivery.targetType}
            </Badge>
            {detail.delivery.usedFallbackFormat ? (
              <Badge tone="warning">{t('gateway.wizard.testPushFallback')}</Badge>
            ) : null}
          </div>

          {detail.diagnostic ? (
            <DiagnosticBanner diagnostic={detail.diagnostic} />
          ) : detail.delivery.lastError && !loading ? (
            <div
              role="alert"
              className="rounded-md border border-danger/30 bg-danger-soft p-3 font-mono text-xs break-all text-danger"
            >
              {detail.delivery.lastError}
            </div>
          ) : null}

          <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-canvas/50 p-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-fg-subtle">{t('gateway.deliveries.field.channelAlias')}</dt>
              <dd className="font-mono break-all text-fg">{detail.delivery.channelAlias}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t('gateway.deliveries.field.targetId')}</dt>
              <dd className="font-mono break-all text-fg">{detail.delivery.targetId}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t('gateway.deliveries.field.dispatchId')}</dt>
              <dd className="font-mono break-all text-fg">{detail.delivery.dispatchId}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t('gateway.deliveries.field.attempts')}</dt>
              <dd className="font-mono text-fg tabular-nums">
                {detail.delivery.attemptCount} / {detail.delivery.maxAttempts}
              </dd>
            </div>
            {detail.delivery.eventId ? (
              <div>
                <dt className="text-fg-subtle">{t('gateway.deliveries.field.eventId')}</dt>
                <dd className="font-mono break-all text-fg">{detail.delivery.eventId}</dd>
              </div>
            ) : null}
            {detail.delivery.providerMessageId ? (
              <div>
                <dt className="text-fg-subtle">{t('gateway.deliveries.field.providerMsgId')}</dt>
                <dd className="font-mono break-all text-fg">{detail.delivery.providerMessageId}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-fg-subtle">{t('gateway.deliveries.field.createdAt')}</dt>
              <dd className="font-mono text-fg tabular-nums">
                {formatShortTimestamp(detail.delivery.createdAt, locale)}
              </dd>
            </div>
            <div>
              <dt className="text-fg-subtle">
                {detail.delivery.deliveredAt
                  ? t('gateway.deliveries.field.deliveredAt')
                  : t('gateway.deliveries.field.nextAttempt')}
              </dt>
              <dd className="font-mono text-fg tabular-nums">
                {detail.delivery.deliveredAt
                  ? formatShortTimestamp(detail.delivery.deliveredAt, locale)
                  : formatShortTimestamp(
                      new Date(detail.delivery.nextAttemptAt).toISOString(),
                      locale,
                    )}
              </dd>
            </div>
          </dl>

          <CodeBlock
            label={t('gateway.deliveries.field.payload')}
            code={
              detail.delivery.title
                ? `${detail.delivery.title}\n\n${detail.delivery.content}`
                : detail.delivery.content
            }
            copyable
          />
        </div>
      ) : null}
    </Drawer>
  );
}
