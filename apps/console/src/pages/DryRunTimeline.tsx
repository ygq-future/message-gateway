import type { DryRunResult } from '@mg/shared/contracts';
import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge, CodeBlock, DiffHighlight, Tabs, useI18n } from '@mg/ui';
import {
  aiTokenTotal,
  formatTokenCount,
  placeholderSegments,
  restorationSegments,
} from '../shared/presentation';
import { AuditEventJson } from '../features/audit/AuditRedaction';
import { categoryLabel, suppressionLabel } from '../features/routing/model';

const AI_STATUS_TONE: Record<
  DryRunResult['stages']['ai']['status'],
  'success' | 'warning' | 'neutral' | 'danger'
> = {
  ok: 'success',
  skipped: 'neutral',
  no_provider: 'warning',
  timeout: 'danger',
  http_error: 'danger',
  request_error: 'danger',
  parse_error: 'danger',
  redaction_error: 'danger',
  provider_error: 'danger',
  corrupted_placeholder: 'danger',
};
function RoutingResult({ result }: StageTimelineProps) {
  const { t } = useI18n();
  const { routing, ai } = result.stages;
  const planned = routing.previews.filter((preview) => preview.wouldDispatch).length;
  const otherRules = routing.matchedRules.filter(
    (rule) => !routing.previews.some((preview) => preview.id === rule.id),
  );
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="grow text-sm font-semibold text-fg">{t('hub.dryRun.routing.result')}</h2>
        <Badge tone="neutral">{t(`hub.dryRun.mode.${result.aiMode}`)}</Badge>
        {!routing.suppressed && routing.matchedRules.length > 0 && (
          <Badge tone="accent">
            {t('hub.dryRun.routing.matched', { count: routing.matchedRules.length })}
          </Badge>
        )}
        <Badge tone={planned ? 'success' : 'warning'} dot>
          {planned
            ? t('hub.dryRun.routing.planned', { count: planned })
            : t('hub.dryRun.routing.wouldNotDispatch')}
        </Badge>
      </div>
      {routing.suppressed ? (
        <p className="text-xs text-warning">{suppressionLabel(routing.suppressionReason, t)}</p>
      ) : routing.matchedRules.length === 0 ? (
        <p className="text-xs text-fg-muted">{t('hub.dryRun.routing.noPreview')}</p>
      ) : null}
      {ai.error && (
        <p role="alert" className="text-xs text-danger">
          {ai.error}
        </p>
      )}
      {ai.output?.reason && (
        <p className="text-xs text-fg-muted">
          <span className="font-semibold">{t('hub.dryRun.ai.reason')} </span>
          {ai.output.reason}
        </p>
      )}
      {routing.previews.map((preview) => (
        <article
          key={preview.id}
          className="flex min-w-0 flex-col gap-2 border-t border-border pt-2"
        >
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <h3 className="font-semibold text-fg">{preview.name}</h3>
            {(preview.channelAliases?.length ? preview.channelAliases : [preview.channelAlias]).map(
              (alias) => (
                <Badge key={alias} tone="accent" mono>
                  {alias}
                </Badge>
              ),
            )}
            <Badge tone={preview.wouldDispatch ? 'success' : 'warning'}>
              {preview.wouldDispatch
                ? t('hub.dryRun.routing.wouldDispatch')
                : t('hub.dryRun.routing.wouldNotDispatch')}
            </Badge>
            {preview.urgency && <Badge tone="neutral">{preview.urgency}</Badge>}
            {preview.fallbackApplied && (
              <Badge tone="warning">{t('hub.routing.preview.fallback')}</Badge>
            )}
          </div>
          {preview.reason && (
            <p className="text-xs text-warning">{suppressionLabel(preview.reason, t)}</p>
          )}
          {preview.content && (
            <CodeBlock
              label={t('hub.dryRun.routing.preview')}
              code={preview.content}
              className="[&_pre]:max-h-80 [&_pre]:overflow-y-auto"
            />
          )}
          <code className="text-[11px] text-fg-subtle">{preview.dispatchId}</code>
        </article>
      ))}
      {otherRules.map((rule) => (
        <p key={rule.id} className="text-xs text-fg-muted">
          {rule.name} · {rule.channelAlias} · {t('hub.dryRun.routing.sharedTarget')}
        </p>
      ))}
    </section>
  );
}
interface StageCardProps {
  index: number;
  title: string;
  badge?: ReactNode;
  children: ReactNode;
}

function StageCard({ index, title, badge, children }: StageCardProps) {
  return (
    <section
      className="mg-enter min-w-0 rounded-lg border border-border bg-surface p-3.5"
      style={{ animationDelay: `${(index - 1) * 12}ms` }}
    >
      <details className="group/stage">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-md hover:bg-subtle focus-visible:ring-2 focus-visible:ring-primary">
          <h2 className="flex grow items-center gap-2 text-sm font-semibold text-fg">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary font-mono text-[11px] font-semibold text-primary-fg tabular-nums">
              {index}
            </span>
            {title}
          </h2>
          {badge}
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-fg-muted transition-transform group-open/stage:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-2 pt-2">{children}</div>
      </details>
    </section>
  );
}

export interface StageTimelineProps {
  result: DryRunResult;
}

export function StageTimeline({ result }: StageTimelineProps) {
  const { t, locale } = useI18n();
  const stages = result.stages;
  const safePayload = stages.redaction.aiSafePayload;
  const aiTokens = stages.ai.tokenUsage
    ? formatTokenCount(aiTokenTotal(stages.ai.tokenUsage), locale)
    : null;
  const [revealed, setRevealed] = useState(false);
  const hits = stages.redaction.reports.flatMap((report) =>
    report.spans.map((span) => ({ ...span, field: report.field })),
  );
  const rules = new Map(hits.map((hit) => [hit.ruleId, hit]));
  const outputs = [
    { value: 'raw', label: t('hub.dryRun.ai.rawOutput'), patch: stages.ai.rawOutput },
    { value: 'restored', label: t('hub.dryRun.ai.output'), patch: stages.ai.output },
  ].flatMap(({ value, label, patch }) =>
    patch
      ? [
          {
            value,
            label,
            content: <CodeBlock language="json" code={JSON.stringify(patch, null, 2)} />,
          },
        ]
      : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-2.5 wrap-anywhere">
      <RoutingResult result={result} />
      {result.warnings.length > 0 ? (
        <section className="flex flex-col gap-1 rounded-lg border border-warning/30 bg-warning-soft p-3">
          <h2 className="text-xs font-semibold text-warning">{t('hub.dryRun.warnings')}</h2>
          <ul className="list-disc pl-4 text-xs text-fg">
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <StageCard
        index={1}
        title={t('hub.dryRun.stage.ingress')}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral" mono>
              {stages.ingress.origin}
            </Badge>
            <Badge tone="neutral" mono>
              {stages.ingress.contentType ?? '—'}
            </Badge>
            <Badge tone="neutral" mono>
              {stages.ingress.bodyBytes} B
            </Badge>
          </div>
        }
      >
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-fg-muted">{t('hub.dryRun.ingress.receivedAt')}</dt>
          <dd className="text-right font-mono text-fg">{stages.ingress.receivedAt}</dd>
          <dt className="text-fg-muted">{t('hub.dryRun.ingress.rawPayload')}</dt>
          <dd className="text-right text-fg">
            {stages.ingress.rawPayload === 'provided'
              ? t('hub.dryRun.ingress.rawProvided')
              : t('hub.dryRun.ingress.rawMissing')}
          </dd>
        </dl>
        <CodeBlock
          label={t('hub.dryRun.ingress.headers')}
          code={JSON.stringify(stages.ingress.headers, null, 2)}
          language="json"
        />
      </StageCard>

      <StageCard
        index={2}
        title={t('hub.dryRun.stage.normalized')}
        badge={
          <Badge tone="accent" mono>
            {stages.normalized.event.sourceType}
          </Badge>
        }
      >
        <AuditEventJson
          event={stages.normalized.event}
          redaction={{ totalHits: hits.length, hits }}
          canReveal={hits.length > 0}
          revealed={revealed}
          onToggle={() => setRevealed(!revealed)}
        />
      </StageCard>

      {safePayload && (
        <StageCard
          index={3}
          title={t('hub.dryRun.stage.redaction')}
          badge={
            <Badge tone={stages.redaction.totalHits > 0 ? 'warning' : 'neutral'} mono>
              {t('hub.dryRun.redaction.totalHits', { count: stages.redaction.totalHits })}
            </Badge>
          }
        >
          <div className="flex flex-wrap gap-1.5">
            {Array.from(rules.values(), (hit) => (
              <Badge key={hit.ruleId} tone="warning" title={hit.ruleKey}>
                {t(`hub.redaction.placeholder.${hit.type}`)} · {hit.ruleKey}
              </Badge>
            ))}
          </div>
          <CodeBlock
            label={t('hub.dryRun.redaction.aiSafe')}
            code={JSON.stringify(safePayload, null, 2)}
            language="json"
          />
        </StageCard>
      )}

      <StageCard
        index={safePayload ? 4 : 3}
        title={t('hub.dryRun.stage.ai')}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={AI_STATUS_TONE[stages.ai.status]} dot>
              {t(`hub.audits.aiStatus.${stages.ai.status}`)}
            </Badge>
            <Badge tone="neutral" mono>
              {stages.ai.latencyMs}ms
            </Badge>
          </div>
        }
      >
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-fg-muted">{t('hub.dryRun.ai.policy')}</dt>
          <dd className="text-right font-mono text-fg">{stages.ai.policy}</dd>
          <dt className="text-fg-muted">{t('hub.dryRun.ai.external')}</dt>
          <dd className="text-right text-fg">
            {stages.ai.externalRequestMade
              ? t('hub.dryRun.ai.externalYes')
              : t('hub.dryRun.ai.externalNo')}
          </dd>
          {aiTokens ? (
            <>
              <dt className="text-fg-muted">{t('hub.dryRun.ai.tokens')}</dt>
              <dd
                className="text-right font-mono text-fg tabular-nums"
                title={aiTokens.exact}
                aria-label={aiTokens.exact}
              >
                {aiTokens.compact}
              </dd>
            </>
          ) : null}
        </dl>
        {stages.ai.output ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-fg-muted">{t('hub.dryRun.ai.category')}</span>
            <Badge tone="neutral">{categoryLabel(stages.ai.output.category, t)}</Badge>
          </div>
        ) : null}
        {outputs.length > 0 && <Tabs items={outputs} />}
        {stages.ai.rawOutput &&
        stages.ai.output &&
        result.restoration.summary &&
        result.restoration.summary.spans.length > 0 ? (
          <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg">
                  {t('hub.dryRun.restoration.title')}
                </h2>
                <p className="mt-0.5 text-xs text-fg-muted">{t('hub.dryRun.restoration.hint')}</p>
              </div>
              <Badge tone="success" mono>
                {t('hub.dryRun.restoration.count', {
                  count: result.restoration.summary.restoredCount,
                })}
              </Badge>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-fg-muted">
                {t('hub.dryRun.restoration.rawSummary')}
              </span>
              <DiffHighlight segments={placeholderSegments(stages.ai.rawOutput.summary)} />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-fg-muted">
                {t('hub.dryRun.restoration.restoredSummary')}
              </span>
              <DiffHighlight
                segments={restorationSegments(
                  stages.ai.output.summary,
                  result.restoration.summary.spans,
                )}
              />
            </div>
            {result.restoration.summary.corrupted.length > 0 ? (
              <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-xs text-danger">
                {t('hub.dryRun.restoration.corrupted', {
                  tokens: result.restoration.summary.corrupted.join(', '),
                })}
              </p>
            ) : null}
          </section>
        ) : null}
      </StageCard>
    </div>
  );
}
