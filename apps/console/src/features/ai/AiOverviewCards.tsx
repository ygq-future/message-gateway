import type { AiProviderAdmin, AiReadinessState } from '@mg/shared/contracts';
import { Badge, Button, Switch, useI18n } from '@mg/ui';
import { Bot } from 'lucide-react';

export function AiAffectedRulesBanner({
  readiness,
  providers,
  testingAll,
  onTestAll,
}: {
  readiness: AiReadinessState;
  providers: AiProviderAdmin[];
  testingAll: boolean;
  onTestAll: () => void;
}) {
  const { t } = useI18n();
  return (
    <section
      role="status"
      className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning-soft/45 p-3.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-fg">
          {t('hub.ai.affectedRulesTitle', { count: readiness.affectedRuleCount })}
        </span>
        <Button
          size="sm"
          variant="outline"
          loading={testingAll}
          disabled={providers.every((p) => !p.enabled)}
          onClick={onTestAll}
        >
          {t('hub.ai.testAll')}
        </Button>
      </div>
      <p className="text-[11px] text-fg-muted">{t('hub.ai.affectedRulesDesc')}</p>
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        {readiness.affectedRules.map((rule) => (
          <Badge key={rule.id} tone="warning">
            {rule.name}
          </Badge>
        ))}
      </div>
    </section>
  );
}

export function AiMasterSwitchCard({
  masterEnabled,
  canEnableMaster,
  switching,
  onToggle,
}: {
  masterEnabled: boolean;
  canEnableMaster: boolean;
  switching: boolean;
  onToggle: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-surface p-3.5">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted sm:row-span-2">
        <Bot className="size-4" aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-sm font-semibold text-fg">{t('hub.ai.masterTitle')}</h2>
        <Badge tone={masterEnabled ? 'success' : 'neutral'} dot>
          {masterEnabled ? t('hub.overview.aiSwitchOn') : t('hub.overview.aiSwitchOff')}
        </Badge>
      </div>
      <div className="shrink-0 sm:row-span-2 sm:self-center">
        <Switch
          checked={masterEnabled}
          disabled={switching || (!masterEnabled && !canEnableMaster)}
          onCheckedChange={onToggle}
          aria-label={t('hub.overview.aiMasterSwitch')}
        />
      </div>
      <p className="col-span-full text-xs text-fg-muted sm:col-span-1 sm:col-start-2">
        {!masterEnabled && !canEnableMaster
          ? t('hub.ai.masterBlockedHint')
          : t('hub.ai.masterHint')}
      </p>
    </section>
  );
}
