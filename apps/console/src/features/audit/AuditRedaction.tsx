import type { AuditRecord } from '@mg/shared/contracts';
import { Badge, Button, CodeBlock, useI18n, type DiffSegment } from '@mg/ui';
import { Eye, EyeOff } from 'lucide-react';
import { auditEventJson } from './audit-masking';

const JSON_SEGMENT_STYLES: Record<DiffSegment['kind'], string> = {
  plain: '',
  redacted:
    'rounded border border-warning/35 bg-warning-soft px-1 py-0.5 font-semibold text-warning',
  restored:
    'rounded border border-success/35 bg-success-soft px-1 py-0.5 font-semibold text-success',
  added: '',
  removed: '',
};

function JsonHighlight({ segments }: { segments: ReadonlyArray<DiffSegment> }) {
  return (
    <>
      {segments.map((segment, index) => (
        <span key={index} className={JSON_SEGMENT_STYLES[segment.kind]} title={segment.tag}>
          {segment.text}
        </span>
      ))}
    </>
  );
}

export function AuditEventJson({
  event,
  redaction,
  revealed,
  canReveal,
  onToggle,
  hideTitle = false,
}: {
  event: AuditRecord['normalized']['event'];
  redaction: Pick<AuditRecord['redaction'], 'hits' | 'totalHits'>;
  revealed: boolean;
  canReveal: boolean;
  onToggle: () => void;
  hideTitle?: boolean;
}) {
  const { t } = useI18n();
  const json = auditEventJson(event, redaction.hits, revealed);
  return (
    <section className="flex max-w-full min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {hideTitle ? (
          <span className="text-xs text-fg-muted">
            {t('hub.dryRun.redaction.totalHits', { count: redaction.totalHits })}
          </span>
        ) : (
          <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.normalized.event')}</h3>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {hideTitle ? null : (
            <Badge tone={redaction.totalHits > 0 ? 'warning' : 'neutral'} mono>
              {t('hub.dryRun.redaction.totalHits', { count: redaction.totalHits })}
            </Badge>
          )}
          {canReveal ? <AuditOriginalToggle revealed={revealed} onToggle={onToggle} /> : null}
        </div>
      </div>
      {canReveal && redaction.hits.length > 0 ? (
        <p className="text-[11px] text-fg-muted">
          {t(revealed ? 'hub.audits.detail.originalWarning' : 'hub.audits.detail.redactionHint')}
        </p>
      ) : null}
      <CodeBlock code={json.code} language="json">
        <JsonHighlight segments={json.segments} />
      </CodeBlock>
    </section>
  );
}

export function AuditOriginalToggle({
  revealed,
  onToggle,
}: {
  revealed: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <Button
      size="sm"
      variant="outline"
      className="ml-auto"
      aria-pressed={revealed}
      leadingIcon={
        revealed ? (
          <EyeOff className="size-3.5" aria-hidden="true" />
        ) : (
          <Eye className="size-3.5" aria-hidden="true" />
        )
      }
      onClick={onToggle}
    >
      {t(revealed ? 'hub.audits.detail.hideOriginal' : 'hub.audits.detail.revealOriginal')}
    </Button>
  );
}
