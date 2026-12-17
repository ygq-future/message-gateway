import { useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Button, Popover, sectionPath, useI18n } from '@mg/ui';
import { BellRing, Check, ChevronDown, Forward, Plus, TextQuote } from 'lucide-react';
import type { RoutingMode } from '../api';
import { useAiReadiness } from '../ai-readiness-context';
import { RoutingTargetPicker } from './routing/RoutingTargetPicker';
import { ROUTING_MODE_DESC_KEYS, ROUTING_MODES, defaultNotificationMode } from './routing/model';
import type { SourceNotificationDraft } from './source/model';

export function NotificationModePicker({
  value,
  onChange,
  disabled,
  inline = false,
  label,
}: {
  value: RoutingMode;
  onChange: (mode: RoutingMode) => void;
  disabled?: boolean;
  inline?: boolean;
  label: string;
}) {
  const { t } = useI18n();
  const { ready, reasonText } = useAiReadiness();
  const [open, setOpen] = useState(false);
  const text = (mode: RoutingMode) => t(`hub.routing.modeOption.${mode}`);
  const locked = (mode: RoutingMode) => !ready && mode !== 'direct';
  const picker = (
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
        {ROUTING_MODES.map((mode) => {
          const Icon = mode === 'direct' ? Forward : mode === 'ai_organize' ? TextQuote : BellRing;
          return (
            <button
              type="button"
              className="flex min-h-9 w-full cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-left text-[13px] text-fg hover:bg-subtle focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent"
              key={mode}
              disabled={locked(mode)}
              aria-pressed={mode === value}
              onClick={() => {
                setOpen(false);
                if (mode !== value) onChange(mode);
              }}
            >
              <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 grow flex-col text-left">
                <span className="truncate font-medium" title={text(mode)}>
                  {text(mode)}
                </span>
                <span className="text-[11px] leading-snug whitespace-normal text-fg-muted">
                  {t(ROUTING_MODE_DESC_KEYS[mode])}
                </span>
              </span>
              <span
                className="flex size-3.5 shrink-0 items-center justify-center"
                aria-hidden="true"
              >
                {mode === value ? <Check className="size-3.5" /> : null}
              </span>
            </button>
          );
        })}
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
  if (inline) return picker;
  return (
    <div className="flex flex-col gap-1">
      {picker}
      <span className="text-[11px] leading-snug text-fg-muted">
        {t(ROUTING_MODE_DESC_KEYS[value])}
      </span>
    </div>
  );
}

export interface SourceNotificationSectionProps {
  draft: SourceNotificationDraft;
  onChange: (next: SourceNotificationDraft) => void;
  destinations: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated: (created: ChannelAliasSummary) => void;
  isNew?: boolean;
  hasExistingRule?: boolean;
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
  hasExistingRule = false,
  partialSaveError,
  retrying = false,
  onRetry,
}: SourceNotificationSectionProps) {
  const { t } = useI18n();
  const { ready } = useAiReadiness();
  const setup = () =>
    onChange({
      ...draft,
      enableNotify: true,
      mode: hasExistingRule ? draft.mode : defaultNotificationMode(ready),
    });
  const stop = () =>
    onChange({
      ...draft,
      enableNotify: false,
      targetChannelAliases: hasExistingRule ? draft.targetChannelAliases : [],
    });
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-fg">{t('hub.sources.notify.sectionTitle')}</h3>
        {draft.enableNotify && (
          <Button type="button" size="sm" variant="ghost" onClick={stop}>
            {hasExistingRule
              ? t('hub.sources.notify.stopBtn')
              : t('hub.sources.notify.cancelSetup')}
          </Button>
        )}
      </div>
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
      {draft.enableNotify ? (
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-[min(100%,14rem)] flex-1">
            <NotificationModePicker
              value={draft.mode}
              label={t('hub.home.mode')}
              onChange={(mode) => onChange({ ...draft, enableNotify: true, mode })}
            />
          </div>
          <div className="min-w-[min(100%,14rem)] flex-[2]">
            <RoutingTargetPicker
              compact
              selectedAliases={draft.targetChannelAliases}
              onChange={(aliases) => onChange({ ...draft, targetChannelAliases: aliases })}
              destinations={destinations}
              onDestinationCreated={onDestinationCreated}
              allowAutoPreselect={isNew}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-fg-muted">
            {hasExistingRule
              ? t('hub.sources.notify.status.paused')
              : t('hub.sources.notify.status.none')}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            leadingIcon={<Plus className="size-3.5" />}
            onClick={setup}
          >
            {hasExistingRule ? t('hub.sources.notify.resumeBtn') : t('hub.home.notify')}
          </Button>
          {hasExistingRule ? null : (
            <span className="text-[11px] text-fg-muted">{t('hub.sources.notify.unsetHint')}</span>
          )}
        </div>
      )}
    </section>
  );
}
