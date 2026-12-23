import type { AdminSource, AuditListItem } from '@mg/shared/contracts';
import { Badge, Button, ListItem, ListPresence, useI18n } from '@mg/ui';
import { ChevronDown } from 'lucide-react';
import { useId } from 'react';
import { formatTimestamp } from '../../api';
import {
  auditMessageDisplay,
  auditOutcome,
  auditSourceDetail,
  auditStatusBadge,
} from '../../shared/presentation';

export function RecentMessageRow({ message, source }: { message: AuditListItem; source: string }) {
  const { t, locale } = useI18n();
  const outcome = auditOutcome(message);
  const statusView = auditStatusBadge(message.status, outcome, t, message.fastPathMatched);
  const display = auditMessageDisplay(message);
  const sender = display.sender
    ? display.senderIsReference
      ? t('hub.audits.dedup.referenceSenderValue', { sender: display.sender })
      : display.sender
    : '';
  const subject = display.subject
    ? display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject
    : t('hub.audits.noSubject');
  return (
    <div className="flex min-w-0 items-center gap-3 border-t border-border/70 py-2.5 text-xs">
      <time
        className="hidden shrink-0 text-fg-muted tabular-nums sm:block"
        dateTime={message.receivedAt}
      >
        {formatTimestamp(message.receivedAt, locale)}
      </time>
      <span className="w-1/4 truncate text-fg-muted" title={source}>
        {source}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate">{subject}</span>
        {sender && (
          <span title={sender} className="truncate text-[11px] text-fg-muted">
            {sender}
          </span>
        )}
        {display.referenceMissing ? (
          <span className="truncate text-[11px] text-fg-muted">
            {t('hub.audits.dedup.referenceUnavailable')}
          </span>
        ) : null}
      </span>
      <Badge tone={statusView.tone}>{statusView.label}</Badge>
    </div>
  );
}

export interface RecentMessagesSectionProps {
  recent: AuditListItem[];
  sources: AdminSource[];
  summaryError: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onViewAll?: () => void;
}

export function RecentMessagesSection({
  recent,
  sources,
  summaryError,
  collapsed = false,
  onToggleCollapsed,
  onViewAll,
}: RecentMessagesSectionProps) {
  const { t } = useI18n();
  const panelId = useId();
  const toggleLabel = collapsed ? t('hub.home.expandRecent') : t('hub.home.collapseRecent');

  return (
    <section className="mg-enter min-w-0 shrink-0">
      <div
        className={
          collapsed ? 'flex items-center justify-between' : 'mb-1 flex items-center justify-between'
        }
      >
        <h2 className="min-w-0 text-sm font-semibold">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={panelId}
            title={toggleLabel}
            onClick={onToggleCollapsed}
            className="group -ml-1 flex min-h-7 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-sm font-semibold text-fg transition-colors hover:bg-subtle focus-visible:outline-2 focus-visible:outline-accent"
          >
            <ChevronDown
              className="size-3.5 shrink-0 text-fg-muted transition-transform duration-150 group-aria-expanded:rotate-180"
              aria-hidden="true"
            />
            <span className="truncate">{t('hub.home.recent')}</span>
            {recent.length > 0 ? (
              <span className="font-mono text-[11px] font-normal text-fg-muted tabular-nums">
                {recent.length}
              </span>
            ) : null}
          </button>
        </h2>
        <Button size="sm" variant="ghost" className="text-accent" onClick={onViewAll}>
          {t('hub.home.all')}
        </Button>
      </div>
      <div id={panelId} className="mg-disclosure" inert={collapsed}>
        <div>
          {summaryError ? (
            <p role="alert" className="text-xs text-warning">
              {t('common.form.unavailable')}
            </p>
          ) : null}
          <ListPresence>
            {recent.map((message) => {
              const source =
                auditSourceDetail(message) ||
                sources.find((s) => s.key === message.sourceKey)?.name ||
                message.sourceKey;
              return (
                <ListItem as="div" key={message.id}>
                  <RecentMessageRow message={message} source={source} />
                </ListItem>
              );
            })}
          </ListPresence>
        </div>
      </div>
    </section>
  );
}
