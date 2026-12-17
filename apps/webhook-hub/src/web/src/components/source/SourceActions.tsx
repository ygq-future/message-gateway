import { useState } from 'react';
import { Button, Popover, useI18n, useToast } from '@mg/ui';
import { Ellipsis } from 'lucide-react';
import { hubApi, type AdminSource } from '../../api';
import type { MailAccount } from '../../mail/api';
import { copyText, publicHookUrl } from '../../presentation';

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
  const [menu, setMenu] = useState(false);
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

  return (
    <Popover
      open={menu}
      onOpenChange={setMenu}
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
    >
      <div className="flex flex-col gap-1 [&>button]:justify-start">
        <Button
          variant="ghost"
          size="sm"
          disabled={readOnly}
          onClick={() => {
            setMenu(false);
            onEdit();
          }}
        >
          {t('common.action.edit')}
        </Button>
        {mail ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={!mailAvailable || busy}
              onClick={() => {
                setMenu(false);
                void handlePollMailbox(mail);
              }}
            >
              {t('hub.sources.mailbox.pollBtn')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setMenu(false);
                onReset(mail);
              }}
            >
              {t('collector.accounts.resetCursors')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMenu(false);
                void copyText(publicHookUrl(hook.key)).then((copied) =>
                  toast.notify({
                    tone: copied ? 'success' : 'error',
                    title: copied ? t('hub.sources.urlCopied') : t('hub.network.copyFailed'),
                  }),
                );
              }}
            >
              {t('hub.sources.action.copyUrl')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMenu(false);
                onQr(hook);
              }}
            >
              {t('hub.network.qr')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setMenu(false);
                void toggleSource(hook, !hook.enabled);
              }}
            >
              {hook.enabled ? t('hub.home.disable') : t('hub.home.enable')}
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="text-danger"
          disabled={!!mail && !mailAvailable}
          onClick={() => {
            setMenu(false);
            onDelete();
          }}
        >
          {t('common.action.delete')}
        </Button>
      </div>
    </Popover>
  );
}
