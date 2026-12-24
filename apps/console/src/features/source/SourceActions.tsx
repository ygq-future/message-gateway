import type { AdminSource, MailAccount } from '@mg/shared/contracts';
import { api } from '../../api';
import { useCallback } from 'react';
import { Button, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { Copy, KeyRound, Power, PowerOff, QrCode, RefreshCw, RotateCcw } from 'lucide-react';
import { copyText, publicHookUrl } from '../../shared/presentation';
import type { ActionMenuItem } from './action-menu-model';
import { sourceFormat } from './model';
import { errorMessage } from '../../shared/error-message';

type SourceItem = { mail: MailAccount; hook: null } | { mail: null; hook: AdminSource };
export function SourceActions({
  row,
  mailAvailable,
  onQr,
  onOpenShoutrrr,
  onUpdate,
  onPoll,
  onReset,
}: {
  row: SourceItem;
  mailAvailable: boolean;
  onQr: (source: AdminSource) => void;
  onOpenShoutrrr: (source: AdminSource) => void;
  onUpdate: (source: AdminSource) => void;
  onPoll: () => Promise<void>;
  onReset: (mail: MailAccount) => void;
}) {
  const { mail, hook } = row;
  const { t } = useI18n();
  const toast = useToast();
  const pollAction = useFormSubmission<[MailAccount], void>({
    allowCleanSubmit: true,
    onSubmit: async (mailbox) => {
      await api.mail.pollAccount(mailbox.id);
      await onPoll();
      toast.notify({ tone: 'success', title: t('hub.sources.mailbox.pollBtn') });
    },
    onError: (err) => {
      toast.notify({ tone: 'error', title: errorMessage(err) });
      return null;
    },
  });

  const toggleAction = useFormSubmission<[AdminSource, boolean], void>({
    allowCleanSubmit: true,
    onSubmit: async (source, enabled) => {
      if (enabled === source.enabled) return;
      const response = await api.sources.update(source.id, { enabled });
      onUpdate(response.source);
      toast.notify({ tone: 'success', title: t('hub.sources.toggleToast') });
    },
    onError: (err) => {
      toast.notify({ tone: 'error', title: errorMessage(err) });
      return null;
    },
  });

  const busy = pollAction.submitting || toggleAction.submitting;
  const handlePollMailbox = useCallback(
    (mailbox: MailAccount) => {
      void pollAction.submit(mailbox);
    },
    [pollAction],
  );
  const toggleSource = useCallback(
    (source: AdminSource, enabled: boolean) => {
      void toggleAction.submit(source, enabled);
    },
    [toggleAction],
  );

  const isShoutrrr = hook !== null && sourceFormat(hook) === 'shoutrrr';

  const actions: ActionMenuItem[] = mail
    ? [
        {
          id: 'poll',
          label: t('hub.sources.mailbox.pollBtn'),
          icon: RefreshCw,
          disabled: !mailAvailable || busy,
          onSelect: () => void handlePollMailbox(mail),
        },
        {
          id: 'reset-cursors',
          label: t('collector.accounts.resetCursors'),
          icon: RotateCcw,
          disabled: busy,
          onSelect: () => onReset(mail),
        },
      ]
    : [
        ...(isShoutrrr
          ? [
              {
                id: 'shoutrrr-url',
                label: t('hub.sources.action.shoutrrrUrl'),
                title: t('hub.sources.action.shoutrrrUrlHint'),
                icon: KeyRound,
                onSelect: () => onOpenShoutrrr(hook),
              },
            ]
          : [
              {
                id: 'copy-url',
                label: t('hub.sources.action.copyUrl'),
                icon: Copy,
                onSelect: () => {
                  void copyText(publicHookUrl(hook.key)).then((copied) =>
                    toast.notify({
                      tone: copied ? 'success' : 'error',
                      title: copied ? t('hub.sources.urlCopied') : t('hub.network.copyFailed'),
                    }),
                  );
                },
              },
              {
                id: 'qr',
                label: t('hub.network.qr'),
                icon: QrCode,
                onSelect: () => onQr(hook),
              },
            ]),
        {
          id: 'toggle',
          label: hook.enabled ? t('hub.home.disable') : t('hub.home.enable'),
          icon: hook.enabled ? PowerOff : Power,
          disabled: busy,
          onSelect: () => void toggleSource(hook, !hook.enabled),
        },
      ];

  return (
    <div className="inline-flex items-center justify-end gap-1">
      {actions.map((entry) => {
        const Icon = entry.icon;
        return (
          <Button
            key={entry.id}
            size="sm"
            className="px-2"
            variant="ghost"
            aria-label={entry.label}
            title={entry.title ?? entry.label}
            disabled={entry.disabled}
            onClick={entry.onSelect}
            leadingIcon={Icon ? <Icon className="size-3.5" aria-hidden="true" /> : undefined}
          >
            <span className="hidden @min-[64rem]/sources:inline">{entry.label}</span>
          </Button>
        );
      })}
    </div>
  );
}
