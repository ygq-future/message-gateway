import { hubApi, type SourceNotificationSummary } from '../../api';
import { defaultNotificationMode } from '../routing/model';
import { INITIAL_SOURCE_NOTIFICATION_DRAFT, type SourceNotificationDraft } from './model';
export function initialNotifyDraft(
  summary?: SourceNotificationSummary,
  aiReady = false,
): SourceNotificationDraft {
  if (summary?.kind === 'simple' && summary.mode) {
    return {
      enableNotify: !summary.paused && summary.activeRuleCount > 0,
      mode: summary.mode,
      targetChannelAliases: [...summary.targetChannelAliases],
      ruleId: summary.ruleId ?? undefined,
      expectedVersion: summary.ruleVersion ?? undefined,
    };
  }
  return {
    ...INITIAL_SOURCE_NOTIFICATION_DRAFT,
    enableNotify: false,
    mode: defaultNotificationMode(aiReady),
  };
}

export function notificationDraftEquals(
  left: SourceNotificationDraft,
  right: SourceNotificationDraft,
): boolean {
  if (left.enableNotify !== right.enableNotify) return false;
  if (left.enableNotify && left.mode !== right.mode) return false;
  const leftTargets = [...left.targetChannelAliases].sort();
  const rightTargets = [...right.targetChannelAliases].sort();
  return (
    leftTargets.length === rightTargets.length &&
    leftTargets.every((alias, index) => alias === rightTargets[index])
  );
}

export type NotificationSavePlan =
  { kind: 'none' } | { kind: 'pause' } | { kind: 'upsert'; resume: boolean };

/**
 * Decides how a save touches notification rules:
 * - metadata-only edits never write (paused, disabled or shared rules are left untouched);
 * - choosing collect-only pauses the source instead of deleting its rule;
 * - enabling notifications upserts and clears a previous pause.
 */
export function planNotificationSave(
  summary: SourceNotificationSummary | undefined,
  baseline: SourceNotificationDraft,
  draft: SourceNotificationDraft,
): NotificationSavePlan {
  if (summary?.kind === 'complex') return { kind: 'none' };
  if (notificationDraftEquals(draft, baseline)) return { kind: 'none' };
  if (draft.enableNotify) {
    if (draft.targetChannelAliases.length === 0) return { kind: 'none' };
    return { kind: 'upsert', resume: summary?.paused === true };
  }
  if (summary?.kind === 'simple') return { kind: 'pause' };
  return { kind: 'none' };
}

export async function applyNotificationPlan(
  sourceRef: string,
  sourceLabel: string,
  plan: NotificationSavePlan,
  draft: SourceNotificationDraft,
): Promise<void> {
  if (plan.kind === 'pause') {
    await hubApi.setSourceNotificationPaused(sourceRef, true);
    return;
  }
  if (plan.kind === 'upsert') {
    await hubApi.upsertQuickSourceNotification({
      sourceRef,
      sourceLabel,
      mode: draft.mode,
      targetChannelAliases: draft.targetChannelAliases,
      ruleId: draft.ruleId,
      expectedVersion: draft.expectedVersion,
      resume: plan.resume,
    });
  }
}
