import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge, CodeBlock, DiffHighlight, useI18n } from '@mg/ui';
import type { AiSafeEventPayload, DryRunResult, FieldRedactionReport } from '../../api';
import {
  aiTokenTotal,
  formatTokenCount,
  placeholderSegments,
  restorationSegments,
} from '../../presentation';
import { categoryLabel, suppressionLabel } from '../routing/model';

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

function fieldValue(payload: AiSafeEventPayload, report: FieldRedactionReport): string {
  switch (report.field) {
    case 'title':
      return payload.title;
    case 'content':
      return payload.content;
    case 'sender.name':
      return payload.sender.name ?? '';
    case 'sender.address':
      return payload.sender.address ?? '';
    case 'sender.platformId':
      return payload.sender.platformId ?? '';
  }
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
      className="mg-enter rounded-lg border border-border bg-surface p-3.5"
      style={{ animationDelay: `${(index - 1) * 12}ms` }}
    >
      <details open className="group/stage">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-md hover:bg-subtle">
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

  return (
    <div className="flex flex-col gap-2.5">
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
        <CodeBlock
          label={t('hub.dryRun.normalized.event')}
          code={JSON.stringify(stages.normalized.event, null, 2)}
          language="json"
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
          {stages.redaction.reports.length > 0 ? (
            <div className="flex flex-col gap-2">
              {stages.redaction.reports.map((report) => (
                <div key={report.field} className="flex flex-col gap-1">
                  <span className="font-mono text-[11px] text-fg-muted">{report.field}</span>
                  <DiffHighlight segments={placeholderSegments(fieldValue(safePayload, report))} />
                </div>
              ))}
              <ul className="flex flex-col divide-y divide-border/70 overflow-hidden rounded-lg border border-border">
                {stages.redaction.reports.flatMap((report) =>
                  report.spans.map((span, index) => (
                    <li
                      key={`${report.field}-${span.ruleKey}-${index}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-mono text-fg-muted">
                        {report.field} · {span.ruleKey}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge tone="warning" mono>
                          {t(`hub.redaction.placeholder.${span.type}`)}
                        </Badge>
                        <code className="text-fg">{span.placeholder}</code>
                      </div>
                    </li>
                  )),
                )}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-fg-muted">{t('hub.dryRun.redaction.noHits')}</p>
          )}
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
        {stages.ai.error ? (
          <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-xs text-danger">
            {stages.ai.error}
          </p>
        ) : null}
        {stages.ai.rawOutput ? (
          <CodeBlock
            label={t('hub.dryRun.ai.rawOutput')}
            code={JSON.stringify(stages.ai.rawOutput, null, 2)}
            language="json"
          />
        ) : null}
        {stages.ai.output ? (
          <CodeBlock
            label={t('hub.dryRun.ai.output')}
            code={JSON.stringify(stages.ai.output, null, 2)}
            language="json"
          />
        ) : null}
      </StageCard>

      <StageCard
        index={safePayload ? 5 : 4}
        title={t('hub.dryRun.stage.routing')}
        badge={
          <Badge tone={stages.routing.suppressed ? 'warning' : 'neutral'} mono>
            {t('hub.dryRun.routing.matched', { count: stages.routing.matchedRules.length })}
          </Badge>
        }
      >
        {stages.routing.suppressed ? (
          <p className="rounded border border-warning/30 bg-warning-soft px-2 py-1 text-xs text-warning">
            {suppressionLabel(stages.routing.suppressionReason, t)}
          </p>
        ) : null}
        {stages.routing.matchedRules.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {stages.routing.matchedRules.map((rule) => (
              <li
                key={rule.id}
                className="flex items-center justify-between gap-2 rounded border border-border/70 bg-canvas/40 px-2 py-1 text-xs"
              >
                <span className="truncate text-fg">{rule.name}</span>
                <Badge tone="accent" mono>
                  {rule.channelAlias}
                </Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {stages.routing.previews.length > 0 ? (
          <div className="flex flex-col gap-2">
            {stages.routing.previews.map((preview) => (
              <div
                key={preview.dispatchId}
                className="flex flex-col gap-1.5 rounded-md border border-border bg-canvas/40 p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge tone={preview.wouldDispatch ? 'success' : 'neutral'} dot>
                      {preview.wouldDispatch
                        ? t('hub.dryRun.routing.wouldDispatch')
                        : t('hub.dryRun.routing.wouldNotDispatch')}
                    </Badge>
                    <Badge tone="accent" mono>
                      {preview.channelAlias}
                    </Badge>
                    {preview.urgency ? (
                      <Badge tone="neutral" mono>
                        {preview.urgency}
                      </Badge>
                    ) : null}
                  </div>
                  <code className="truncate font-mono text-[11px] text-fg-muted">
                    {preview.dispatchId}
                  </code>
                </div>
                {preview.reason ? <p className="text-xs text-fg-muted">{preview.reason}</p> : null}
                {preview.content ? (
                  <pre className="max-h-52 overflow-auto rounded border border-border bg-surface p-2 font-mono text-xs whitespace-pre-wrap text-fg">
                    {preview.content}
                  </pre>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-fg-muted">{t('hub.dryRun.routing.noPreview')}</p>
        )}
      </StageCard>

      {stages.ai.rawOutput &&
      stages.ai.output &&
      result.restoration.summary &&
      result.restoration.summary.spans.length > 0 ? (
        <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-fg">{t('hub.dryRun.restoration.title')}</h2>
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
    </div>
  );
}
