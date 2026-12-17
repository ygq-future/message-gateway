import { Badge, Button, Switch, Tooltip, useI18n } from '@mg/ui';
import { ArrowUp, ArrowDown, Pencil, Trash2 } from 'lucide-react';
import { type ChannelAliasSummary } from '@mg/shared/contracts';
import type { RoutingRule, InternalMailbox } from '../../api';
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
  onDelete,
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
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const summary = summarizeRoutingRule(rule, { t, channels, mailboxes });
  const recipients = [...new Set(summary.targets)];

  return (
    <li
      className={`flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 transition-colors ${
        rule.enabled ? '' : 'opacity-70'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-subtle font-mono text-[11px] text-fg-muted tabular-nums">
            {index + 1}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="truncate text-[13px] font-medium text-fg">{rule.name}</p>
              {summary.upgradable ? (
                <Badge tone="warning">{t('hub.routing.card.legacyTemplate')}</Badge>
              ) : null}
            </div>
            <p className="text-xs break-words text-fg">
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
                    <span className="break-words whitespace-pre-line">{recipients.join('\n')}</span>
                  }
                >
                  <button
                    type="button"
                    className="cursor-help text-left font-medium underline decoration-fg-subtle decoration-dotted underline-offset-4"
                    aria-label={`${summary.destination} · ${t('hub.routing.card.targets')} · ${recipients.join('、')}`}
                  >
                    {summary.destination}
                  </button>
                </Tooltip>
              ) : (
                <span className="font-medium">{summary.destination}</span>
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
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Pencil className="size-3.5" />}
            onClick={onEdit}
          >
            {t('common.action.edit')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
    </li>
  );
}
