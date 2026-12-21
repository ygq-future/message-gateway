import { useState } from 'react';
import { Button, useI18n, useToast } from '@mg/ui';
import { Copy, Power, PowerOff, QrCode, RefreshCw, RotateCcw } from 'lucide-react';
import { hubApi, type AdminSource } from '../../api';
import type { MailAccount } from '../../api/mail';
import { copyText, publicHookUrl } from '../../shared/presentation';
import type { ActionMenuItem } from './action-menu-model';

type SourceItem = { mail: MailAccount; hook: null } | { mail: null; hook: AdminSource };
export function SourceActions({
  row,
  mailAvailable,
  onQr,
  onUpdate,
  onPoll,
  onReset,
}: {
  row: SourceItem;
  mailAvailable: boolean;
  onQr: (source: AdminSource) => void;
  onUpdate: (source: AdminSource) => void;
  onPoll: () => Promise<void>;
  onReset: (mail: MailAccount) => void;
}) {
  const { mail, hook } = row;
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const handlePollMailbox = async (mailbox: MailAccount) => {
    setBusy(true);
    try {
      await hubApi.pollMailbox(mailbox.id);
      await onPoll();
      toast.notify({ tone: 'success', title: t('hub.sources.mailbox.pollBtn') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const toggleSource = async (source: AdminSource, enabled: boolean) => {
    setBusy(true);
    try {
      const response = await hubApi.updateSource(source.id, { enabled });
      onUpdate(response.source);
      toast.notify({ tone: 'success', title: t('hub.sources.toggleToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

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
            title={entry.label}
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
