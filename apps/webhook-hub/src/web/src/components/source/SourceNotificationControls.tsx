import { useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Button, Drawer, Popover, StickyFormActions, Switch, useI18n, useToast } from '@mg/ui';
import { Check, ChevronDown, GitBranch, Plus } from 'lucide-react';
import { hubApi, HubApiError, type RoutingMode, type SourceNotificationSummary } from '../../api';
import { useAiReadiness } from '../../ai-readiness-context';
import { NotificationModePicker } from '../SourceNotificationSection';
import { isActivePersonalDestination, isGroupDestination } from '../routing/model';
import { RoutingTargetPicker } from '../routing/RoutingTargetPicker';

interface Props {
  sourceRef: string;
  sourceLabel: string;
  summary?: SourceNotificationSummary;
  destinations: readonly ChannelAliasSummary[];
  gatewayOffline: boolean;
  onOpenRule?: (id: string) => void;
  onDestinationCreated: (created: ChannelAliasSummary) => void;
  onRefresh: () => Promise<void>;
}

export function SourceNotificationControls({
  sourceRef,
  sourceLabel,
  summary,
  destinations,
  gatewayOffline,
  onOpenRule,
  onDestinationCreated,
  onRefresh,
}: Props) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready } = useAiReadiness();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<'rules' | 'targets' | 'editor' | null>(null);
  const [draft, setDraft] = useState<{ mode: RoutingMode; targets: string[] }>({
    mode: 'direct',
    targets: [],
  });
  const [error, setError] = useState<string | null>(null);
  if (!summary)
    return <span className="col-span-3 text-xs text-fg-muted">{t('common.form.unavailable')}</span>;
  const { kind, mode, paused, targetChannelAliases: aliases, rules, activeRuleCount } = summary;
  const complex = kind === 'complex' || (kind === 'simple' && !activeRuleCount);
  const targets = aliases.map((alias) => destinations.find((d) => d.alias === alias));
  const targetLabel = targets.map((d, i) => d?.displayName ?? aliases[i]).join(', ');
  const canReplace = targets.length === 1 && targets[0] && isActivePersonalDestination(targets[0]);
  const needsAi = mode !== null && mode !== 'direct';
  const editor = (choice: RoutingMode) => {
    setDraft({ mode: choice, targets: aliases });
    setError(null);
    setOpen('editor');
  };
  const update = async (action: { paused: boolean } | { mode: RoutingMode; targets: string[] }) => {
    setBusy(true);
    setError(null);
    try {
      if ('paused' in action) await hubApi.setSourceNotificationPaused(sourceRef, action.paused);
      else
        await hubApi.upsertQuickSourceNotification({
          sourceRef,
          sourceLabel,
          mode: action.mode,
          targetChannelAliases: action.targets,
          ruleId: summary.ruleId ?? undefined,
          expectedVersion: summary.ruleVersion ?? undefined,
        });
      setOpen(null);
      await onRefresh();
    } catch (err) {
      if (err instanceof HubApiError && err.code === 'version_conflict') {
        setOpen(null);
        toast.notify({ tone: 'error', title: t('hub.routing.versionConflict') });
        await onRefresh();
      } else {
        const message = err instanceof Error ? err.message : String(err);
        if (open === 'editor') setError(message);
        else toast.notify({ tone: 'error', title: message });
      }
    } finally {
      setBusy(false);
    }
  };
  const selectMode = (choice: RoutingMode | 'collect_only') => {
    if (choice === 'collect_only') return;
    if (kind === 'none' || aliases.length === 0 || (choice === 'direct' && needsAi)) {
      editor(choice);
      return;
    }
    void update({ mode: choice, targets: aliases });
  };
  const switchLabel = `${sourceLabel} · ${paused ? t('hub.sources.notify.resumeBtn') : t('hub.sources.notify.pauseBtn')}`;
  return (
    <>
      {complex ? (
        <div className="col-span-2 min-w-0">
          <Popover
            align="start"
            open={open === 'rules'}
            onOpenChange={(show) => setOpen(show ? 'rules' : null)}
            trigger={
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<GitBranch className="size-3.5" />}
                trailingIcon={<ChevronDown className="size-3.5" />}
              >
                {activeRuleCount
                  ? t('hub.sources.notify.status.complex', { count: rules.length })
                  : t('common.status.disabled')}
              </Button>
            }
          >
            <div className="flex max-h-72 max-w-72 flex-col gap-1 overflow-auto">
              {rules.map((rule) => (
                <Button
                  key={rule.id}
                  variant="ghost"
                  size="sm"
                  className="h-auto justify-start text-left whitespace-normal"
                  onClick={() => onOpenRule?.(rule.id)}
                >
                  <span className="min-w-0 break-words">
                    {rule.name}
                    {!rule.enabled ? ` · ${t('common.status.disabled')}` : null}
                    {rule.shared ? (
                      <span className="block text-xs text-warning">
                        {t('hub.sources.notify.sharedNotice', { count: rule.impactedSourceCount })}
                      </span>
                    ) : null}
                  </span>
                </Button>
              ))}
            </div>
          </Popover>
        </div>
      ) : (
        <>
          <div className="min-w-0">
            <NotificationModePicker
              inline
              allowCollect={kind === 'none'}
              disabled={busy || gatewayOffline}
              label={`${sourceLabel} · ${t('hub.home.mode')}`}
              value={mode ?? 'collect_only'}
              onChange={selectMode}
            />
          </div>
          <div className="min-w-0">
            {mode ? (
              <Popover
                align="start"
                open={open === 'targets'}
                onOpenChange={(show) => setOpen(show ? 'targets' : null)}
                trigger={
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || gatewayOffline || (needsAi && !ready)}
                    className="max-w-full px-1.5"
                    aria-label={`${sourceLabel} · ${t('hub.home.target')} · ${targetLabel}`}
                    trailingIcon={<ChevronDown className="size-3.5 shrink-0 text-fg-muted" />}
                  >
                    <span className="truncate" title={targetLabel}>
                      {targetLabel}
                    </span>
                  </Button>
                }
              >
                <div className="flex max-h-72 max-w-72 flex-col gap-1 overflow-auto">
                  {canReplace
                    ? destinations.filter(isActivePersonalDestination).map((d) => (
                        <Button
                          key={d.id}
                          size="sm"
                          variant="ghost"
                          className="justify-between"
                          onClick={() => {
                            setOpen(null);
                            if (aliases[0] !== d.alias) void update({ mode, targets: [d.alias] });
                          }}
                        >
                          <span className="truncate">{d.displayName}</span>
                          {aliases[0] === d.alias ? (
                            <Check className="size-3.5 text-accent" />
                          ) : null}
                        </Button>
                      ))
                    : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="justify-start text-accent"
                    onClick={() => editor(mode)}
                  >
                    {t('hub.home.editTargets')}
                  </Button>
                </div>
              </Popover>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="px-1.5 text-accent"
                disabled={busy || gatewayOffline}
                leadingIcon={<Plus className="size-3.5" />}
                onClick={() => editor('direct')}
              >
                {t('hub.home.notify')}
              </Button>
            )}
          </div>
        </>
      )}
      <div className="flex items-center justify-center">
        {activeRuleCount > 0 ? (
          <Switch
            checked={!paused}
            disabled={
              busy ||
              (paused &&
                !ready &&
                (needsAi || rules.some((rule) => rule.enabled && rule.mode !== 'direct')))
            }
            aria-label={switchLabel}
            onCheckedChange={(enabled) => {
              void update({ paused: !enabled });
            }}
          />
        ) : (
          <span className="text-fg-muted">—</span>
        )}
      </div>
      {open === 'editor' ? (
        <Drawer
          open
          onOpenChange={(show) => {
            if (!show) setOpen(null);
          }}
          saving={busy}
          title={t('hub.sources.notify.quickEditTitle', { name: sourceLabel })}
        >
          <div className="flex flex-col gap-4">
            <NotificationModePicker
              label={t('hub.home.mode')}
              value={draft.mode}
              allowCollect={false}
              disabled={busy}
              onChange={(choice) => {
                if (choice !== 'collect_only') setDraft({ ...draft, mode: choice });
              }}
            />
            <RoutingTargetPicker
              selectedAliases={draft.targets}
              onChange={(targets) => setDraft({ ...draft, targets })}
              destinations={destinations}
              onDestinationCreated={onDestinationCreated}
              gatewayOffline={gatewayOffline}
              allowAutoPreselect={kind === 'none'}
            />
            {needsAi && draft.mode === 'direct' ? (
              <p className="text-xs text-warning">{t('hub.home.originalWarning')}</p>
            ) : null}
            {draft.targets.some((alias) =>
              destinations.some((d) => d.alias === alias && isGroupDestination(d)),
            ) ? (
              <p className="text-xs text-warning">{t('hub.home.groupWarning')}</p>
            ) : null}
            {error ? (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            ) : null}
            <StickyFormActions>
              <Button variant="outline" onClick={() => setOpen(null)}>
                {t('common.action.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={
                  gatewayOffline ||
                  !draft.targets.length ||
                  (draft.mode !== 'direct' && !ready) ||
                  draft.targets.some(
                    (alias) =>
                      !destinations.some(
                        (d) =>
                          d.alias === alias && d.enabled && (!d.status || d.status === 'active'),
                      ),
                  )
                }
                onClick={() => {
                  void update(draft);
                }}
              >
                {t('common.action.save')}
              </Button>
            </StickyFormActions>
          </div>
        </Drawer>
      ) : null}
    </>
  );
}
