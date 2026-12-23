import type { RoutingMode } from '@mg/shared/contracts';
import { Select, sectionPath, useI18n, type SelectOption } from '@mg/ui';
import { BellRing, Forward, TextQuote } from 'lucide-react';
import { withConsoleBasePath } from '../../shared/base-path';
import { handleInAppLinkClick } from '../../shared/navigation';
import { useAiReadiness } from '../ai/ai-readiness-context';
import { ROUTING_MODE_DESC_KEYS, ROUTING_MODES } from './model';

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
  const text = (mode: RoutingMode) => t(`hub.routing.modeOption.${mode}`);
  const locked = (mode: RoutingMode) => !ready && mode !== 'direct';
  const options: SelectOption<RoutingMode>[] = ROUTING_MODES.map((mode) => {
    const Icon = mode === 'direct' ? Forward : mode === 'ai_organize' ? TextQuote : BellRing;
    return {
      value: mode,
      label: text(mode),
      description: t(ROUTING_MODE_DESC_KEYS[mode]),
      icon: <Icon className="size-3.5" aria-hidden="true" />,
      disabled: locked(mode),
    };
  });
  const footer = !ready ? (
    <>
      {reasonText || t('hub.ai.readiness.unknown')}{' '}
      <a
        href={withConsoleBasePath(sectionPath('ai'))}
        onClick={(event) => handleInAppLinkClick(event, sectionPath('ai'))}
        className="inline-block py-1 text-accent hover:underline focus-visible:outline-accent"
      >
        {t('hub.ai.readiness.gotoAi')}
      </a>
    </>
  ) : undefined;

  return (
    <Select<RoutingMode>
      searchable
      value={value}
      onValueChange={(mode) => {
        if (mode !== value) onChange(mode);
      }}
      options={options}
      disabled={disabled}
      aria-label={`${label} · ${text(value)}`}
      description={inline ? undefined : t(ROUTING_MODE_DESC_KEYS[value])}
      footer={footer}
      triggerVariant={inline ? 'inline' : 'field'}
      popupWidth={inline ? 'content' : 'trigger'}
      triggerTone={locked(value) ? 'warning' : 'default'}
      className={inline ? 'max-w-full' : undefined}
    />
  );
}
