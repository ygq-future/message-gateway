import { useEffect, useRef, useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Badge, Button, Checkbox, useI18n } from '@mg/ui';
import { ChevronDown, Plus } from 'lucide-react';
import { DestinationQuickForm } from '../DestinationQuickWizard';
import {
  describeChannelTarget,
  isGroupDestination,
  isSinglePersonalDestinationAutoSelectable,
} from './model';

export interface RoutingTargetPickerProps {
  selectedAliases: string[];
  onChange: (aliases: string[]) => void;
  destinations: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated?: (created: ChannelAliasSummary) => void;
  gatewayOffline?: boolean;
  /** True only when creating a fresh rule/binding with no explicit selection yet. */
  allowAutoPreselect?: boolean;
  /** Render a compact single-line trigger that expands the picker in place. */
  compact?: boolean;
}

import {
  resolveAutoPreselect,
  requiresGroupConfirmation,
  toggleAliasSelection,
  selectedDestinationNames,
} from './selection';
export function RoutingTargetPicker({
  selectedAliases,
  onChange,
  destinations,
  onDestinationCreated,
  gatewayOffline = false,
  allowAutoPreselect = false,
  compact = false,
}: RoutingTargetPickerProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(!compact);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<ChannelAliasSummary | null>(null);
  const autoAppliedRef = useRef(false);

  const onlyPersonal = isSinglePersonalDestinationAutoSelectable(destinations);

  useEffect(() => {
    const decision = resolveAutoPreselect({
      allowAutoPreselect,
      alreadyApplied: autoAppliedRef.current,
      selectedAliases,
      destinations,
    });
    if (decision.applied) autoAppliedRef.current = true;
    if (decision.alias) onChange([decision.alias]);
  }, [allowAutoPreselect, destinations, selectedAliases, onChange]);

  const autoPreselected =
    allowAutoPreselect &&
    onlyPersonal !== null &&
    selectedAliases.length === 1 &&
    selectedAliases[0] === onlyPersonal.alias;

  const hasGroupSelected = destinations.some(
    (d) => selectedAliases.includes(d.alias) && isGroupDestination(d),
  );

  const toggleDestination = (dest: ChannelAliasSummary, checked: boolean) => {
    if (checked && requiresGroupConfirmation(dest) && !selectedAliases.includes(dest.alias)) {
      setPendingGroup(dest);
      return;
    }
    setPendingGroup(null);
    onChange(toggleAliasSelection(selectedAliases, dest.alias, checked));
  };

  const confirmPendingGroup = () => {
    if (!pendingGroup) return;
    const alias = pendingGroup.alias;
    setPendingGroup(null);
    onChange(toggleAliasSelection(selectedAliases, alias, true));
  };

  const handleCreated = (created: ChannelAliasSummary) => {
    setWizardOpen(false);
    setExpanded(true);
    onDestinationCreated?.(created);
    onChange(toggleAliasSelection(selectedAliases, created.alias, true));
  };

  const selectedNames = selectedDestinationNames(selectedAliases, destinations);
  const expandedNow = expanded || wizardOpen;
  const selectedTargetsSummary = selectedAliases
    .flatMap((alias) => {
      const dest = destinations.find((d) => d.alias === alias);
      return dest ? (dest.targets ?? []).map((target) => describeChannelTarget(target, t)) : [];
    })
    .join(' · ');
  const unknownAliases = selectedAliases.filter(
    (alias) => !destinations.some((d) => d.alias === alias),
  );

  const compactTrigger = compact ? (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-expanded={expandedNow}
      className="min-w-0 flex-1 justify-between"
      title={selectedNames.join(', ') || undefined}
      trailingIcon={<ChevronDown className="size-3.5 shrink-0 text-fg-muted" />}
      onClick={() => {
        if (wizardOpen) setWizardOpen(false);
        setExpanded((prev) => !prev);
      }}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {selectedAliases.length === 0 ? (
          <span className="truncate text-fg-muted">{t('hub.routing.targetsCompactEmpty')}</span>
        ) : (
          <>
            <span className="truncate">{selectedNames.join('、')}</span>
            {hasGroupSelected ? (
              <Badge tone="warning">{t('hub.routing.destKindGroup')}</Badge>
            ) : null}
            {selectedTargetsSummary ? (
              <span className="hidden truncate text-[11px] text-fg-muted sm:inline">
                {selectedTargetsSummary}
              </span>
            ) : null}
          </>
        )}
      </span>
    </Button>
  ) : (
    <span className="text-xs font-medium text-fg">
      {selectedAliases.length > 0
        ? `${t('hub.home.target')} (${selectedAliases.length})`
        : t('hub.home.target')}
    </span>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {compactTrigger}
        <span className="flex items-center gap-1.5">
          {compact && expandedNow ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setWizardOpen(false);
                setExpanded(false);
              }}
            >
              {t('hub.routing.doneEdit')}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={wizardOpen}
            aria-label={compact ? t('hub.routing.addDestinationInline') : undefined}
            disabled={gatewayOffline}
            leadingIcon={<Plus className="size-3.5" />}
            onClick={() => {
              if (compact) setExpanded(true);
              setWizardOpen((prev) => !prev);
            }}
          >
            {compact ? null : t('hub.routing.addDestinationInline')}
          </Button>
        </span>
      </div>

      {unknownAliases.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {unknownAliases.map((unknownAlias) => (
            <Badge key={unknownAlias} tone="danger" mono>
              {unknownAlias} ({t('hub.routing.destInvalidWarning')})
            </Badge>
          ))}
        </div>
      ) : null}

      {compact && !expandedNow ? null : (
        <>
          {autoPreselected ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-accent">
              <span>{t('hub.routing.destAutoPreselected')}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  onChange(toggleAliasSelection(selectedAliases, onlyPersonal.alias, false))
                }
              >
                {t('hub.routing.destAutoPreselectCancel')}
              </Button>
            </div>
          ) : null}

          {hasGroupSelected ? (
            <p className="text-[11px] text-warning">{t('hub.routing.destGroupWarning')}</p>
          ) : null}

          {pendingGroup ? (
            <div
              role="group"
              aria-label={t('hub.routing.destGroupConfirm')}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-soft/40 px-2.5 py-1.5 text-[11px] text-fg"
            >
              <span>
                {t('hub.routing.destGroupConfirmPrompt', { name: pendingGroup.displayName })}
              </span>
              <span className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPendingGroup(null)}
                >
                  {t('common.action.cancel')}
                </Button>
                <Button type="button" size="sm" variant="primary" onClick={confirmPendingGroup}>
                  {t('hub.routing.destGroupConfirm')}
                </Button>
              </span>
            </div>
          ) : null}

          {wizardOpen ? (
            <div className="rounded-md border border-border bg-surface p-2.5">
              <DestinationQuickForm
                onCancel={() => setWizardOpen(false)}
                onCompleted={handleCreated}
              />
            </div>
          ) : (
            <>
              {destinations.length === 0 ? (
                <div className="rounded-md border border-dashed border-border bg-subtle/40 px-3 py-2.5 text-xs text-fg-muted">
                  {gatewayOffline ? t('hub.dest.gatewayOffline') : t('hub.dest.emptyDesc')}
                </div>
              ) : (
                <ul className="grid grid-cols-1 gap-1" aria-label={t('hub.home.target')}>
                  {destinations.map((dest) => {
                    const checked = selectedAliases.includes(dest.alias);
                    const isGroup = isGroupDestination(dest);
                    const isCollection = dest.kind === 'group';
                    const targets = dest.targets ?? [];
                    const statusTone =
                      !dest.enabled || dest.status === 'disabled'
                        ? 'neutral'
                        : dest.status === 'empty'
                          ? 'warning'
                          : dest.status === 'invalid'
                            ? 'danger'
                            : null;

                    return (
                      <li
                        key={dest.id ?? dest.alias}
                        className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 transition-colors ${
                          checked
                            ? 'border-accent/50 bg-accent-soft/25'
                            : 'border-border bg-surface hover:border-border-strong'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(next) => toggleDestination(dest, next)}
                            aria-label={`${dest.displayName} (${dest.alias})`}
                          />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <div className="flex min-w-0 flex-wrap items-center gap-1">
                              <span className="truncate text-xs font-medium text-fg">
                                {dest.displayName}
                              </span>
                              {isCollection ? (
                                <Badge tone="neutral">
                                  {t('hub.routing.destKindCollection', {
                                    count: dest.bindingCount ?? targets.length,
                                  })}
                                </Badge>
                              ) : null}
                              <Badge tone={isGroup ? 'warning' : 'neutral'}>
                                {isGroup
                                  ? t('hub.routing.destKindGroup')
                                  : t('hub.routing.destKindPersonal')}
                              </Badge>
                              {statusTone ? (
                                <Badge tone={statusTone}>
                                  {dest.status === 'empty'
                                    ? t('hub.routing.destEmptyWarning')
                                    : dest.status === 'invalid'
                                      ? t('hub.routing.destInvalidWarning')
                                      : t('hub.routing.destDisabledWarning')}
                                </Badge>
                              ) : null}
                            </div>
                            {targets.length > 0 ? (
                              <span className="truncate text-[11px] text-fg-muted">
                                {targets
                                  .map((target) => describeChannelTarget(target, t))
                                  .join(' · ')}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
