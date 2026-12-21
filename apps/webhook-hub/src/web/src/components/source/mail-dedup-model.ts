import type { MailDedupSettings as MailDedupConfig } from '@mg/shared';

export interface DraftGroup {
  key: string;
  name: string;
  accountIds: string[];
}

export interface DedupDraft {
  enabled: boolean;
  mode: MailDedupConfig['mode'];
  windowMinutes: string;
  scope: MailDedupConfig['scope'];
  groups: DraftGroup[];
  stripForwardHeaders: boolean;
  logDuplicates: boolean;
}

export interface DedupIssue {
  path: readonly PropertyKey[];
  message: string;
}

let groupKeySequence = 0;

export function nextGroupKey(): string {
  groupKeySequence += 1;
  return `dedup-group-${groupKeySequence}`;
}

export function draftFromSettings(settings: MailDedupConfig): DedupDraft {
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    windowMinutes: String(settings.windowMinutes),
    scope: settings.scope,
    groups: settings.groups.map((group) => ({
      key: nextGroupKey(),
      name: group.name,
      accountIds: [...group.accountIds],
    })),
    stripForwardHeaders: settings.stripForwardHeaders,
    logDuplicates: settings.logDuplicates,
  };
}

export function settingsFromDraft(draft: DedupDraft): MailDedupConfig {
  return {
    enabled: draft.enabled,
    mode: draft.mode,
    windowMinutes: Number(draft.windowMinutes.trim()),
    scope: draft.scope,
    groups: draft.groups.map((group) => ({
      name: group.name.trim(),
      accountIds: Array.from(
        new Set(group.accountIds.map((accountId) => accountId.trim()).filter(Boolean)),
      ),
    })),
    stripForwardHeaders: draft.stripForwardHeaders,
    logDuplicates: draft.logDuplicates,
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
