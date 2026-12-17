import type {
  PushTargetType,
  PushProviderType,
  GatewayProviderAccount,
  BindingSessionSnapshot,
} from '../api';
export type WizardPlatform = 'telegram' | 'qq_official';

export interface WizardTargetDraft {
  targetType: PushTargetType;
  targetId: string;
  targetLabel: string;
  chatKind: 'private' | 'group';
}

export interface WizardPlatformDefaults {
  matching: GatewayProviderAccount[];
  mode: 'reuse' | 'new';
  defaultProviderId: string;
}

/**
 * Credentials are entered once. Whenever the platform already has a usable bot,
 * the compact form defaults to reusing it so the operator never re-types secrets.
 */
export function resolvePlatformDefaults(
  platform: PushProviderType,
  list: GatewayProviderAccount[],
): WizardPlatformDefaults {
  const matching = list.filter((p) => p.providerType === platform && p.enabled);
  return {
    matching,
    mode: matching.length > 0 ? 'reuse' : 'new',
    defaultProviderId: matching[0]?.id ?? '',
  };
}

/** Turns a guided-binding session capture into a bindable target draft. */
export function resolveCapturedTarget(
  session: Partial<
    Pick<
      BindingSessionSnapshot,
      | 'capturedTargetId'
      | 'capturedTargetType'
      | 'capturedTargetLabel'
      | 'capturedSender'
      | 'capturedChatKind'
    >
  >,
  platform: PushProviderType,
): WizardTargetDraft | null {
  const targetId = session.capturedTargetId?.trim();
  if (!targetId) return null;
  const targetType = session.capturedTargetType ?? (platform === 'telegram' ? 'chat' : 'c2c');
  const chatKind =
    session.capturedChatKind === 'group' || targetType === 'group' ? 'group' : 'private';
  const targetLabel =
    (session.capturedTargetLabel ?? '').trim() || (session.capturedSender ?? '').trim();
  return { targetType, targetId, targetLabel, chatKind };
}

/** Manual binding stays in the collapsed advanced section but yields the same draft. */
export function inferManualTarget(
  platform: PushProviderType,
  rawTargetType: PushTargetType,
  rawTargetId: string,
  rawTargetLabel?: string,
): WizardTargetDraft | null {
  const targetId = rawTargetId.trim();
  if (!targetId) return null;
  const isTelegram = platform === 'telegram';
  const targetType: PushTargetType = isTelegram
    ? 'chat'
    : rawTargetType === 'group'
      ? 'group'
      : 'c2c';
  const chatKind =
    targetType === 'group' || (isTelegram && targetId.startsWith('-')) ? 'group' : 'private';
  return { targetType, targetId, targetLabel: (rawTargetLabel ?? '').trim(), chatKind };
}

/** Auto-names a destination so the compact form needs zero required text input. */
export function deriveDestinationName(input: {
  platform: PushProviderType;
  targetId: string;
  targetLabel?: string | null;
  chatKind: 'private' | 'group';
}): string {
  const explicit = input.targetLabel?.trim();
  if (explicit) return explicit;
  const tail = input.targetId.trim().slice(-6);
  const kind = input.chatKind === 'group' ? 'Group' : 'Chat';
  const platformName =
    input.platform === 'telegram' ? 'Telegram' : input.platform === 'qq_official' ? 'QQ' : 'Bot';
  return [platformName, kind, tail].filter(Boolean).join(' ');
}

export type DestinationDraftIssue = 'provider' | 'target' | 'group';

export function validateDestinationDraft(input: {
  providerAccountId: string;
  target: WizardTargetDraft | null;
  groupConfirmed: boolean;
}): DestinationDraftIssue | null {
  if (!input.providerAccountId) return 'provider';
  if (!input.target || !input.target.targetId.trim()) return 'target';
  if (input.target.chatKind === 'group' && !input.groupConfirmed) return 'group';
  return null;
}
