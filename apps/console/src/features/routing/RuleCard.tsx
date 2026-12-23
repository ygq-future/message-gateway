import type { RoutingRule, InternalMailbox } from '@mg/shared/contracts';
import { Badge, Button, ListItem, Switch, Tooltip, useI18n } from '@mg/ui';
import { ArrowUp, ArrowDown } from 'lucide-react';
import { type ChannelAliasSummary } from '@mg/shared/contracts';
import { summarizeRoutingRule } from './model';

export function RuleCard({
  rule,
  index,
  total,
  channels,
  mailboxes,
  busy,
  onToggle,
  onMove,
  onEdit,
}: {
  rule: RoutingRule;
  index: number;
  total: number;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes: ReadonlyArray<InternalMailbox>;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onMove: (direction: -1 | 1) => void;
  onEdit: () => void;
}) {
  const { t } = useI18n();
  const summary = summarizeRoutingRule(rule, { t, channels, mailboxes });
  const recipients = [...new Set(summary.targets)];

  return (
    <ListItem>
      <div
        className={`flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 transition-colors ${
          rule.enabled ? '' : 'opacity-70'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div
            className="group/edit flex min-w-0 flex-1 cursor-pointer items-start gap-2"
            onClick={onEdit}
          >
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-subtle font-mono text-[11px] text-fg-muted tabular-nums">
              {index + 1}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onEdit();
                  }}
                  className="max-w-full cursor-pointer truncate rounded-sm text-left text-[13px] font-medium text-fg underline-offset-4 transition-colors group-hover/edit:text-accent group-hover/edit:underline focus-visible:outline-accent"
                >
                  {rule.name}
                </button>
                {summary.upgradable ? (
                  <Badge tone="warning">{t('hub.routing.card.legacyTemplate')}</Badge>
                ) : null}
              </div>
              <p className="text-xs wrap-break-word text-fg-muted">
                {summary.messages}
                <span className="mx-1 text-fg-subtle" aria-hidden="true">
                  →
                </span>
                {summary.mode}
                <span className="mx-1 text-fg-subtle" aria-hidden="true">
                  →
                </span>
                {recipients.length ? (
                  <Tooltip
                    content={
                      <span className="wrap-break-word whitespace-pre-line">
                        {recipients.join('\n')}
                      </span>
                    }
                  >
                    <span
                      tabIndex={0}
                      className="font-medium text-fg underline decoration-fg-subtle decoration-dotted underline-offset-4"
                      aria-label={`${summary.destination} · ${t('hub.routing.card.targets')} · ${recipients.join('、')}`}
                    >
                      {summary.destination}
                    </span>
                  </Tooltip>
                ) : (
                  <span className="font-medium text-fg">{summary.destination}</span>
                )}
              </p>
            </div>
          </div>
          <Switch
            checked={rule.enabled}
            disabled={busy}
            onCheckedChange={onToggle}
            aria-label={`${rule.name} ${t('hub.routing.field.enabled')}`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/70 pt-2">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              disabled={index === 0}
              aria-label={t('hub.routing.moveUp')}
              onClick={() => onMove(-1)}
            >
              <ArrowUp className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              disabled={index === total - 1}
              aria-label={t('hub.routing.moveDown')}
              onClick={() => onMove(1)}
            >
              <ArrowDown className="size-3.5" />
            </Button>
            <span className="ml-1 font-mono text-[11px] text-fg-subtle tabular-nums">
              {t('hub.routing.field.priorityShort')} {rule.priority}
            </span>
            <Badge tone="neutral">{summary.format}</Badge>
            {summary.extras.map((extra) => (
              <span key={extra} className="text-[11px] text-fg-muted">
                {extra}
              </span>
            ))}
          </div>
        </div>
      </div>
    </ListItem>
  );
}
