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
import {
  inlineActionsForTier,
  overflowMenuItems,
  type ActionMenuEntry,
  type ActionMenuTier,
} from './action-menu-model';

type SourceItem = { mail: MailAccount; hook: null } | { mail: null; hook: AdminSource };
export function SourceActions({
  row,
  tier,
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
  tier: ActionMenuTier;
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
    inlineFrom: 'sm',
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
          inlineFrom: 'md',
          onSelect: () => void handlePollMailbox(mail),
        },
        {
          id: 'reset-cursors',
          label: t('collector.accounts.resetCursors'),
          icon: RotateCcw,
          disabled: busy,
          inlineFrom: 'lg',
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
          inlineFrom: 'md',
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

  const inlineActions = inlineActionsForTier(actions, tier);
  const menuLabel = t('hub.home.actions', { source: name });
  return (
    <div className="inline-flex items-center justify-end gap-1">
      {inlineActions.map((entry) => {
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
      <ActionMenu
        label={menuLabel}
        items={overflowMenuItems(actions, tier)}
        trigger={
          <Button size="icon" variant="ghost" aria-label={menuLabel} loading={busy}>
            <Ellipsis className="size-4" aria-hidden="true" />
          </Button>
        }
      />
    </div>
  );
}
