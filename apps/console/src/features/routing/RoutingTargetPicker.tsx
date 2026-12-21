import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Badge, Button, Select, ConfirmDialog, Tooltip, useI18n } from '@mg/ui';
import { Plus } from 'lucide-react';
import { DestinationQuickForm } from '../destination/DestinationQuickWizard';
import {
  describeChannelTarget,
  isGroupDestination,
  isSinglePersonalDestinationAutoSelectable,
} from './model';
import {
  buildDestinationOptions,
  destinationStatusWarning,
  requiresGroupConfirmation,
  resolveAutoPreselect,
  toggleAliasSelection,
  type DestinationStatusWarning,
} from './selection';

export interface RoutingTargetPickerProps {
  selectedAliases: string[];
  onChange: (aliases: string[]) => void;
  destinations: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated?: (created: ChannelAliasSummary) => void;
  /** True only when creating a fresh rule/binding with no explicit selection yet. */
  allowAutoPreselect?: boolean;
  /** Hide the section label and keep the add-destination action icon-only for dense rows. */
  compact?: boolean;
  disabled?: boolean;
}

export function RoutingTargetPicker({
  selectedAliases,
  onChange,
  destinations,
  onDestinationCreated,
  allowAutoPreselect = false,
  compact = false,
  disabled = false,
}: RoutingTargetPickerProps) {
  const { t } = useI18n();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<{ names: string[]; aliases: string[] } | null>(
    null,
  );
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

  const options = useMemo(() => buildDestinationOptions(destinations, t), [destinations, t]);

  const byAlias = useMemo(() => new Map(destinations.map((d) => [d.alias, d])), [destinations]);
  const handleSelectionChange = (next: string[]) => {
    const previous = new Set(selectedAliases);
    const names: string[] = [];
    for (const alias of next) {
      const destination = byAlias.get(alias);
      if (destination && !previous.has(alias) && requiresGroupConfirmation(destination))
        names.push(destination.displayName);
    }
    if (names.length) setPendingGroup({ names, aliases: next });
    else onChange(next);
  };

  const handleCreated = (created: ChannelAliasSummary) => {
    setWizardOpen(false);
    onDestinationCreated?.(created);
    onChange(toggleAliasSelection(selectedAliases, created.alias, true));
  };

  const selectedDestinations = selectedAliases
    .map((alias) => byAlias.get(alias))
    .filter((dest): dest is ChannelAliasSummary => Boolean(dest));
  const selectedWarnings = selectedDestinations
    .map((destination) => ({
      destination,
      warning: destinationStatusWarning(destination, t),
    }))
    .filter(
      (entry): entry is { destination: ChannelAliasSummary; warning: DestinationStatusWarning } =>
        Boolean(entry.warning),
    );
  const selectedDestinationDetails = selectedDestinations;
  const unknownAliases = selectedAliases.filter((alias) => !byAlias.has(alias));

  return (
    <div
      className={
        compact
          ? 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 *:col-span-full'
          : 'flex min-w-0 flex-col gap-2'
      }
    >
      <div
        className={
          compact
            ? 'col-start-2! col-end-3! row-start-1'
            : 'flex items-center justify-between gap-2'
        }
      >
        {!compact ? (
          <span className="text-xs font-medium text-fg">
            {selectedAliases.length > 0
              ? `${t('hub.home.target')} (${selectedAliases.length})`
              : t('hub.home.target')}
          </span>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={wizardOpen}
          aria-label={compact ? t('hub.routing.addDestinationInline') : undefined}
          disabled={disabled || wizardOpen}
          leadingIcon={<Plus className="size-3.5" />}
          onClick={() => setWizardOpen(true)}
        >
          {compact ? null : t('hub.routing.addDestinationInline')}
        </Button>
      </div>

      {unknownAliases.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {unknownAliases.map((unknownAlias) => (
            <Button
              key={unknownAlias}
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onChange(selectedAliases.filter((alias) => alias !== unknownAlias))}
            >
              {unknownAlias} ({t('hub.routing.destInvalidWarning')}) ×
            </Button>
          ))}
        </div>
      ) : null}

      {wizardOpen ? (
        <div className="mg-enter rounded-md border border-border bg-surface p-2.5">
          <DestinationQuickForm onCancel={() => setWizardOpen(false)} onCompleted={handleCreated} />
        </div>
      ) : destinations.length === 0 ? (
        <div
          className={`rounded-md border border-dashed border-border bg-subtle/40 px-3 py-2 text-xs text-fg-muted ${compact ? 'col-start-1! col-end-2! row-start-1' : ''}`}
        >
          {t('hub.dest.emptyDesc')}
        </div>
      ) : (
        <Select
          multiple
          searchable
          value={selectedAliases}
          onValueChange={handleSelectionChange}
          options={options}
          disabled={disabled}
          aria-label={t('hub.home.target')}
          placeholder={
            compact ? t('hub.routing.targetsCompactEmpty') : t('common.form.selectPlaceholder')
          }
          className={compact ? 'col-start-1! col-end-2! row-start-1 min-w-0' : 'min-w-0'}
        />
      )}

      {autoPreselected ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-accent">
          <span>{t('hub.routing.destAutoPreselected')}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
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

      {selectedDestinationDetails.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-subtle/30 px-2.5 py-1.5 text-[11px] text-fg-muted">
          {selectedDestinationDetails.map((destination) => {
            const targets = destination.targets ?? [];
            const label = targets.map((target) => describeChannelTarget(target, t)).join('、');
            const kind =
              destination.kind === 'group'
                ? t('hub.routing.destKindCollection', {
                    count: destination.bindingCount ?? targets.length,
                  })
                : isGroupDestination(destination)
                  ? t('hub.routing.destKindGroup')
                  : t('hub.routing.destKindPersonal');
            return (
              <li key={destination.alias} className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span className="min-w-0 wrap-anywhere text-fg">{destination.displayName}</span>
                  {label ? (
                    <Tooltip
                      content={
                        <span className="block max-h-52 overflow-y-auto wrap-anywhere">
                          {label}
                        </span>
                      }
                    >
                      <button
                        type="button"
                        aria-label={label}
                        className="shrink-0 cursor-help rounded text-accent hover:underline"
                      >
                        {kind}
                      </button>
                    </Tooltip>
                  ) : (
                    <Badge>{kind}</Badge>
                  )}
                </span>
                {label ? <span className="min-w-0 wrap-anywhere">{label}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {selectedWarnings.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {selectedWarnings.map(({ destination, warning }) => (
            <Badge key={destination.alias} tone={warning.tone}>
              {destination.displayName} · {warning.label}
            </Badge>
          ))}
        </div>
      ) : null}

      {pendingGroup && (
        <ConfirmDialog
          open
          title={t('hub.routing.destGroupConfirm')}
          description={t('hub.routing.destGroupConfirmPrompt', {
            name: pendingGroup.names.join('、'),
          })}
          onOpenChange={(open) => {
            if (!open) setPendingGroup(null);
          }}
          onConfirm={() => {
            onChange(pendingGroup.aliases);
            setPendingGroup(null);
          }}
        />
      )}
    </div>
  );
}
