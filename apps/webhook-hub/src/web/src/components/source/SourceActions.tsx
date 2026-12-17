import { useState } from 'react';
import { Button, useI18n, useToast } from '@mg/ui';
import {
  Copy,
  Ellipsis,
  Pencil,
  Power,
  PowerOff,
  QrCode,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { hubApi, type AdminSource } from '../../api';
import type { MailAccount } from '../../mail/api';
import { copyText, publicHookUrl } from '../../presentation';
import { ActionMenu } from './ActionMenu';
import type { ActionMenuEntry } from './action-menu-model';

type SourceItem = { mail: MailAccount; hook: null } | { mail: null; hook: AdminSource };
export function SourceActions({
  row,
  readOnly,
  mailAvailable,
  onEdit,
  onDelete,
  onQr,
  onUpdate,
  onPoll,
  onReset,
}: {
  row: SourceItem;
  readOnly: boolean;
  mailAvailable: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onQr: (source: AdminSource) => void;
  onUpdate: (source: AdminSource) => void;
  onPoll: () => Promise<void>;
  onReset: (mail: MailAccount) => void;
}) {
  const { mail, hook } = row;
  const item = mail ?? hook;
  const name = item.name;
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

  const editEntry: ActionMenuEntry = {
    id: 'edit',
    label: t('common.action.edit'),
    icon: Pencil,
    disabled: readOnly,
    onSelect: onEdit,
  };
  const deleteEntry: ActionMenuEntry = {
    id: 'delete',
    label: t('common.action.delete'),
    icon: Trash2,
    destructive: true,
    disabled: !!mail && !mailAvailable,
    onSelect: onDelete,
  };
  const actions: ActionMenuEntry[] = mail
    ? [
        editEntry,
        { type: 'separator', id: 'edit-divider' },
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
        { type: 'separator', id: 'delete-divider' },
        deleteEntry,
      ]
    : [
        editEntry,
        { type: 'separator', id: 'edit-divider' },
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
        { type: 'separator', id: 'delete-divider' },
        deleteEntry,
      ];

  return (
    <ActionMenu
      label={t('hub.home.actions', { source: name })}
      items={actions}
      trigger={
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('hub.home.actions', { source: name })}
          loading={busy}
        >
          <Ellipsis className="size-4" />
        </Button>
      }
    />
  );
}
