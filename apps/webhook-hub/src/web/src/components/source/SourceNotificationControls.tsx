import { DESTINATION_DRAFT_KEY } from '../DestinationQuickWizard';
import { useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  Button,
  Drawer,
  Popover,
  Select,
  StickyFormActions,
  Switch,
  useDrawerCloseGuard,
  useDrawerDraft,
  readDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { ChevronDown, GitBranch, Plus } from 'lucide-react';
import { hubApi, HubApiError, type RoutingMode, type SourceNotificationSummary } from '../../api';
import { useAiReadiness } from '../../ai-readiness-context';
import { NotificationModePicker } from '../SourceNotificationSection';
import {
  defaultNotificationMode,
  isActivePersonalDestination,
  isGroupDestination,
} from '../routing/model';
import { RoutingTargetPicker } from '../routing/RoutingTargetPicker';

interface Props {
  sourceRef: string;
  sourceLabel: string;
  summary?: SourceNotificationSummary;
  destinations: readonly ChannelAliasSummary[];
  onOpenRule?: (id: string) => void;
  onDestinationCreated: (created: ChannelAliasSummary) => void;
  onRefresh: () => Promise<void>;
}

export function SourceNotificationControls({
  sourceRef,
  sourceLabel,
  summary,
  destinations,
  onOpenRule,
  onDestinationCreated,
  onRefresh,
}: Props) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready } = useAiReadiness();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<'rules' | 'editor' | null>(null);
  const [draft, setDraft] = useState<{ mode: RoutingMode; targets: string[] }>({
    mode: 'direct',
    targets: [],
  });
  const [editorBaseline, setEditorBaseline] = useState<{ mode: RoutingMode; targets: string[] }>({
    mode: 'direct',
    targets: [],
  });
  const [error, setError] = useState<string | null>(null);
  const draftKey = `hub:source-notify:${sourceRef}`;
  const editorDraft = useDrawerDraft({
    key: draftKey,
    baseline: editorBaseline,
    value: draft,
    enabled: open === 'editor',
  });
  const closeEditor = useDrawerCloseGuard({
    isDirty: editorDraft.isDirty,
    saving: busy,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onClose: () => setOpen(null),
    onDiscard: editorDraft.discard,
    onRetain: editorDraft.retain,
  });
  if (!summary)
    return <span className="col-span-3 text-xs text-fg-muted">{t('common.form.unavailable')}</span>;
  const { kind, mode, paused, targetChannelAliases: aliases, rules, activeRuleCount } = summary;
  const complex = kind === 'complex' || (kind === 'simple' && !activeRuleCount);
  const targets = aliases.map((alias) => destinations.find((d) => d.alias === alias));
  const targetLabel = targets.map((d, i) => d?.displayName ?? aliases[i]).join(', ');
  const canReplace = targets.length === 1 && targets[0] && isActivePersonalDestination(targets[0]);
  const needsAi = mode !== null && mode !== 'direct';
  const editor = (choice: RoutingMode) => {
    const next = { mode: choice, targets: aliases };
    setDraft(readDrawerDraft<typeof draft>(draftKey) ?? next);
    setEditorBaseline(next);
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
      if (open === 'editor') editorDraft.markSaved(draft);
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
  const selectMode = (choice: RoutingMode) => {
    if (choice !== 'direct' && !ready) return;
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
          <div className="flex min-w-0 items-center gap-1">
            {mode ? (
              <NotificationModePicker
                inline
                disabled={busy}
                label={`${sourceLabel} · ${t('hub.home.mode')}`}
                value={mode}
                onChange={selectMode}
              />
            ) : (
              <span className="text-xs text-fg-muted">{t('hub.sources.notify.status.none')}</span>
            )}
          </div>
          <div className="min-w-0">
            {mode ? (
              <div className="flex min-w-0 items-center gap-1">
                {canReplace ? (
                  <Select
                    searchable
                    value={aliases[0] ?? null}
                    onValueChange={(alias) => {
                      if (aliases[0] !== alias) void update({ mode, targets: [alias] });
                    }}
                    options={destinations
                      .filter(isActivePersonalDestination)
                      .map((destination) => ({
                        value: destination.alias,
                        label: destination.displayName,
                      }))}
                    disabled={busy || (needsAi && !ready)}
                    aria-label={`${sourceLabel} · ${t('hub.home.target')} · ${targetLabel}`}
                    className="max-w-full min-w-0"
                  />
                ) : (
                  <span
                    className="min-w-0 flex-1 truncate px-1.5 text-xs text-fg"
                    title={targetLabel}
                  >
                    {targetLabel}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 px-1.5 text-accent"
                  disabled={busy || (needsAi && !ready)}
                  aria-label={`${sourceLabel} · ${t('hub.home.editTargets')}${t('hub.home.target')}`}
                  onClick={() => editor(mode)}
                >
                  {t('hub.home.editTargets')}
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="px-1.5 text-accent"
                disabled={busy}
                leadingIcon={<Plus className="size-3.5" />}
                onClick={() => editor(defaultNotificationMode(ready))}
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
            if (!show) closeEditor();
          }}
          saving={busy}
          title={t('hub.sources.notify.quickEditTitle', { name: sourceLabel })}
        >
          <div className="flex flex-col gap-4">
            <NotificationModePicker
              label={t('hub.home.mode')}
              value={draft.mode}
              disabled={busy}
              onChange={(choice) => setDraft({ ...draft, mode: choice })}
            />
            <RoutingTargetPicker
              selectedAliases={draft.targets}
              onChange={(targets) => setDraft({ ...draft, targets })}
              destinations={destinations}
              onDestinationCreated={onDestinationCreated}
              allowAutoPreselect={kind === 'none'}
              disabled={busy}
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
              <Button variant="outline" onClick={closeEditor}>
                {t('common.action.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={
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
