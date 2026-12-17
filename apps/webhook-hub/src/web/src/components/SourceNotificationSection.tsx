import { useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Button, Popover, sectionPath, useI18n } from '@mg/ui';
import { Archive, BellRing, Check, ChevronDown, Forward, TextQuote } from 'lucide-react';
import type { RoutingMode } from '../api';
import { useAiReadiness } from '../ai-readiness-context';
import { RoutingTargetPicker } from './routing/RoutingTargetPicker';
import { ROUTING_MODES } from './routing/model';
import type { SourceNotificationDraft } from './source/model';

export function NotificationModePicker({
  value,
  onChange,
  disabled,
  inline = false,
  allowCollect = true,
  label,
}: {
  value: RoutingMode | 'collect_only';
  onChange: (mode: RoutingMode | 'collect_only') => void;
  disabled?: boolean;
  inline?: boolean;
  allowCollect?: boolean;
  label: string;
}) {
  const { t } = useI18n();
  const { ready, reasonText } = useAiReadiness();
  const [open, setOpen] = useState(false);
  const text = (mode: typeof value) =>
    mode === 'collect_only' ? t('hub.home.collect') : t(`hub.routing.modeOption.${mode}`);
  const locked = (mode: typeof value) => !ready && mode !== 'direct' && mode !== 'collect_only';
  return (
    <Popover
      align="start"
      open={open}
      onOpenChange={setOpen}
      width={inline ? 'content' : 'trigger'}
      className="p-1!"
      trigger={
        <Button
          type="button"
          size="sm"
          variant={inline ? 'ghost' : 'outline'}
          disabled={disabled}
          aria-label={`${label} · ${text(value)}`}
          className={`max-w-full min-w-0 justify-between ${inline ? 'px-1.5' : 'w-full'} ${locked(value) ? 'text-warning' : ''}`}
          trailingIcon={<ChevronDown className="size-3.5 shrink-0 text-fg-muted" />}
        >
          <span className="min-w-0 flex-1 truncate text-left">{text(value)}</span>
        </Button>
      }
    >
      <div className="flex flex-col gap-0.5">
        {(allowCollect ? (['collect_only', ...ROUTING_MODES] as const) : ROUTING_MODES).map(
          (mode) => {
            const Icon =
              mode === 'collect_only'
                ? Archive
                : mode === 'direct'
                  ? Forward
                  : mode === 'ai_organize'
                    ? TextQuote
                    : BellRing;
            return (
              <button
                type="button"
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded px-2 text-left text-[13px] text-fg hover:bg-subtle focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent"
                key={mode}
                disabled={locked(mode)}
                aria-pressed={mode === value}
                onClick={() => {
                  setOpen(false);
                  if (mode !== value) onChange(mode);
                }}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span
                  className="min-w-0 grow truncate text-left whitespace-nowrap"
                  title={text(mode)}
                >
                  {text(mode)}
                </span>
                <span
                  className="flex size-3.5 shrink-0 items-center justify-center"
                  aria-hidden="true"
                >
                  {mode === value ? <Check className="size-3.5" /> : null}
                </span>
              </button>
            );
          },
        )}
        {!ready ? (
          <div className="mt-1 w-0 min-w-full border-t border-border px-2 pt-2 text-xs whitespace-normal text-fg-muted">
            {reasonText || t('hub.ai.readiness.unknown')}{' '}
            <a
              href={sectionPath('ai')}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block py-1 text-accent hover:underline focus-visible:outline-accent"
            >
              {t('hub.ai.readiness.gotoAi')}
            </a>
          </div>
        ) : null}
      </div>
    </Popover>
  );
}

export interface SourceNotificationSectionProps {
  draft: SourceNotificationDraft;
  onChange: (next: SourceNotificationDraft) => void;
  destinations: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated: (created: ChannelAliasSummary) => void;
  isNew?: boolean;
  partialSaveError?: string | null;
  retrying?: boolean;
  onRetry?: () => void;
}

export function SourceNotificationSection({
  draft,
  onChange,
  destinations,
  onDestinationCreated,
  isNew = false,
  partialSaveError,
  retrying = false,
  onRetry,
}: SourceNotificationSectionProps) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3">
      <h3 className="text-xs font-medium text-fg">{t('hub.sources.notify.sectionTitle')}</h3>
      {partialSaveError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning-soft/45 px-3 py-2 text-xs"
        >
          <span>{t('hub.sources.notify.partialSaved', { error: partialSaveError })}</span>
          {onRetry ? (
            <Button type="button" size="sm" variant="outline" loading={retrying} onClick={onRetry}>
              {t('hub.sources.notify.retrySave')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-36 flex-1">
          <NotificationModePicker
            value={draft.enableNotify ? draft.mode : 'collect_only'}
            label={t('hub.home.mode')}
            onChange={(mode) =>
              onChange({
                ...draft,
                enableNotify: mode !== 'collect_only',
                mode: mode === 'collect_only' ? draft.mode : mode,
              })
            }
          />
        </div>
        {draft.enableNotify ? (
          <div className="min-w-48 flex-[2]">
            <RoutingTargetPicker
              compact
              selectedAliases={draft.targetChannelAliases}
              onChange={(aliases) => onChange({ ...draft, targetChannelAliases: aliases })}
              destinations={destinations}
              onDestinationCreated={onDestinationCreated}
              allowAutoPreselect={isNew}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
