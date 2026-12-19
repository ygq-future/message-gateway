import { Badge, Button, Checkbox, useI18n } from '@mg/ui';
import { PlayCircle, RotateCcw, Trash2 } from 'lucide-react';

export interface MessageBatchBarProps {
  mailCount: number;
  selectedMailCount: number;
  retryableMailCount: number;
  purgeableMailCount: number;
  allMailSelected: boolean;
  selectedTargetCount: number;
  batchMailRetrying: boolean;
  batchRedriving: boolean;
  purgingMail: boolean;
  onSelectAllMail: (checked: boolean) => void;
  onRetrySelectedMail: () => void;
  onPurgeSelectedMail: () => void;
  onRetrySelectedTargets: () => void;
}

export function MessageBatchBar({
  mailCount,
  selectedMailCount,
  retryableMailCount,
  purgeableMailCount,
  allMailSelected,
  selectedTargetCount,
  batchMailRetrying,
  batchRedriving,
  purgingMail,
  onSelectAllMail,
  onRetrySelectedMail,
  onPurgeSelectedMail,
  onRetrySelectedTargets,
}: MessageBatchBarProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-subtle/30 px-2.5 py-1.5">
      {mailCount > 0 ? (
        <>
          <Checkbox
            checked={allMailSelected}
            indeterminate={selectedMailCount > 0 && !allMailSelected}
            label={t('collector.logs.outbox.selectAll')}
            onCheckedChange={onSelectAllMail}
          />
          <Badge tone="neutral" mono>
            {t('gateway.deliveries.mailSelected', { count: selectedMailCount })}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            loading={batchMailRetrying}
            disabled={retryableMailCount === 0}
            leadingIcon={<PlayCircle className="size-3.5" />}
            onClick={onRetrySelectedMail}
          >
            {t('gateway.deliveries.retryMailSelected', { count: retryableMailCount })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={purgingMail}
            disabled={purgeableMailCount === 0}
            leadingIcon={<Trash2 className="size-3.5" />}
            onClick={onPurgeSelectedMail}
          >
            {t('gateway.deliveries.purgeMailSelected', { count: purgeableMailCount })}
          </Button>
        </>
      ) : null}
      <Button
        size="sm"
        variant="primary"
        loading={batchRedriving}
        disabled={selectedTargetCount === 0}
        leadingIcon={<RotateCcw className="size-3.5" />}
        onClick={onRetrySelectedTargets}
      >
        {t('gateway.deliveries.redriveSelected', { count: selectedTargetCount })}
      </Button>
    </div>
  );
}
