import { describe, expect, it } from 'bun:test';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { isSinglePersonalDestinationAutoSelectable } from '../src/features/routing/model';
import { OUTCOME_TONE } from '../src/shared/presentation';

const PERSONAL_DEST: ChannelAliasSummary = {
  id: 'dest-p1',
  alias: 'tg-personal',
  displayName: 'Personal Telegram',
  enabled: true,
  kind: 'destination',
  hasGroupTarget: false,
  status: 'active',
  bindingCount: 1,
  providers: ['telegram'],
  targets: [
    {
      targetType: 'chat',
      targetId: '10001',
      label: 'Me',
      providerType: 'telegram',
      accountName: 'Ops TG Bot',
      isGroup: false,
    },
  ],
};

const GROUP_DEST: ChannelAliasSummary = {
  id: 'dest-g1',
  alias: 'qq-group',
  displayName: 'Alerts Group',
  enabled: true,
  kind: 'destination',
  hasGroupTarget: true,
  status: 'active',
  bindingCount: 1,
  providers: ['qq_official'],
  targets: [
    {
      targetType: 'group',
      targetId: 'GROUP_1',
      label: 'Team Group',
      providerType: 'qq_official',
      accountName: 'QQ Bot',
      isGroup: true,
    },
  ],
};

describe('Personal notification UI safeguards', () => {
  it('auto-preselects ONLY when a single active personal destination exists (never group chats or mixed groups)', () => {
    expect(isSinglePersonalDestinationAutoSelectable([PERSONAL_DEST])?.alias).toBe('tg-personal');
    // Group chat must NEVER auto-preselect
    expect(isSinglePersonalDestinationAutoSelectable([GROUP_DEST])).toBeNull();
    // Group collection must NEVER auto-preselect
    expect(
      isSinglePersonalDestinationAutoSelectable([
        { ...PERSONAL_DEST, id: 'grp-1', kind: 'group', hasGroupTarget: false },
      ]),
    ).toBeNull();
    // Two personal destinations -> operator chooses explicitly
    expect(
      isSinglePersonalDestinationAutoSelectable([
        PERSONAL_DEST,
        { ...PERSONAL_DEST, id: 'dest-p2', alias: 'qq-personal' },
      ]),
    ).toBeNull();
  });

  it('never uses delivered/success tone for Gateway 202 dispatched receipt', () => {
    expect(OUTCOME_TONE.dispatched).not.toBe('success');
    expect(OUTCOME_TONE.delivered).toBe('success');
    expect(OUTCOME_TONE.partial_delivered).toBe('warning');
    expect(OUTCOME_TONE.failed).toBe('danger');
  });
});
