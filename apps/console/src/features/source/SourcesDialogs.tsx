import type {
  AdminSource,
  MailAccount,
  MailProviderPreset,
  RoutingRule,
} from '@mg/shared/contracts';
import { ConfirmDialog, DrawerPresence, useI18n } from '@mg/ui';
import { publicHookUrl } from '../../shared/presentation';
import { AccountDrawer } from '../mail/AccountDrawer';
import { IngressQrDialog } from '../network/IngressQr';
import { SourceDrawer } from './SourceDrawer';
import { SourceRuleLinks } from './SourceRuleLinks';
import { makeSourceRef, type LinkedSourceRule, type SourceRuleLinkContext } from './rules';

export interface SourcesDialogsProps {
  drawerOpen: boolean;
  editing: AdminSource | null;
  openAdvanced?: boolean;
  rules: RoutingRule[];
  linkContext: SourceRuleLinkContext;
  linkedByRef: Map<string, LinkedSourceRule[]>;
  onDrawerOpenChange: (open: boolean) => void;
  onSourceCommitted?: (saved: AdminSource, previousKey?: string) => void;
  onSourceSaved: (saved: AdminSource) => void;
  onRequestDeleteSource: (source: AdminSource) => void;
  mailboxDrawer: {
    account: MailAccount | null;
    presets: MailProviderPreset[];
    proxy: string | null;
  } | null;
  mailAvailable: boolean;
  onCloseMailboxDrawer: () => void;
  onRequestDeleteMailbox: (account: MailAccount) => void;
  onMailboxSaved: () => Promise<void>;
  resettingAccount: MailAccount | null;
  resetting: boolean;
  onCancelReset: () => void;
  onConfirmReset: () => void;
  deletingMailbox: MailAccount | null;
  mailboxDeleteBusy: boolean;
  onCancelDeleteMailbox: () => void;
  onConfirmDeleteMailbox: () => void;
  qrSource: AdminSource | null;
  onCloseQr: () => void;
  deleting: AdminSource | null;
  deleteBusy: boolean;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

export function SourcesDialogs(props: SourcesDialogsProps) {
  const { t } = useI18n();
  const {
    drawerOpen,
    editing,
    openAdvanced = false,
    rules,
    linkContext,
    linkedByRef,
    onDrawerOpenChange,
    onSourceCommitted,
    onSourceSaved,
    onRequestDeleteSource,
    mailboxDrawer,
    mailAvailable,
    onCloseMailboxDrawer,
    onRequestDeleteMailbox,
    onMailboxSaved,
    resettingAccount,
    resetting,
    onCancelReset,
    onConfirmReset,
    deletingMailbox,
    mailboxDeleteBusy,
    onCancelDeleteMailbox,
    onConfirmDeleteMailbox,
    qrSource,
    onCloseQr,
    deleting,
    deleteBusy,
    onCancelDelete,
    onConfirmDelete,
  } = props;

  return (
    <>
      <DrawerPresence>
        {drawerOpen ? (
          <SourceDrawer
            key={`${editing?.id ?? 'new'}:${openAdvanced ? 'advanced' : 'default'}`}
            open={drawerOpen}
            source={editing}
            openAdvanced={openAdvanced}
            rules={rules}
            linkContext={linkContext}
            onOpenChange={onDrawerOpenChange}
            onSourceCommitted={onSourceCommitted}
            onDelete={editing ? () => onRequestDeleteSource(editing) : undefined}
            onSaved={onSourceSaved}
          />
        ) : null}
      </DrawerPresence>

      <DrawerPresence>
        {mailboxDrawer && (
          <AccountDrawer
            open
            editingAccount={mailboxDrawer.account}
            presets={mailboxDrawer.presets}
            globalProxyUrl={mailboxDrawer.proxy}
            rulesSection={
              mailboxDrawer.account ? (
                <SourceRuleLinks
                  sourceRef={makeSourceRef('mailbox', mailboxDrawer.account.id)}
                  linkedRules={
                    linkedByRef.get(makeSourceRef('mailbox', mailboxDrawer.account.id)) ?? []
                  }
                />
              ) : undefined
            }
            onDelete={
              mailboxDrawer.account && mailAvailable
                ? () => {
                    if (mailboxDrawer.account) onRequestDeleteMailbox(mailboxDrawer.account);
                  }
                : undefined
            }
            onOpenChange={(open) => {
              if (!open) onCloseMailboxDrawer();
            }}
            onSaved={onMailboxSaved}
          />
        )}
      </DrawerPresence>

      <ConfirmDialog
        open={resettingAccount !== null}
        onOpenChange={(open) => {
          if (!open) onCancelReset();
        }}
        title={t('collector.accounts.resetCursorsTitle')}
        description={
          resettingAccount?.firstSyncPolicy === 'latest_n'
            ? t('collector.accounts.resetCursorsLatest', {
                name: resettingAccount.name,
                count: resettingAccount.latestN,
              })
            : t('collector.accounts.resetCursorsDesc', { name: resettingAccount?.name ?? '' })
        }
        confirmLabel={t('collector.accounts.resetCursors')}
        loading={resetting}
        onConfirm={onConfirmReset}
      />

      <ConfirmDialog
        open={deletingMailbox !== null}
        onOpenChange={(open) => {
          if (!open) onCancelDeleteMailbox();
        }}
        title={t('common.action.delete')}
        description={t('hub.sources.mailbox.deleteConfirm', {
          name: deletingMailbox?.name ?? '',
        })}
        variant="danger"
        loading={mailboxDeleteBusy}
        onConfirm={onConfirmDeleteMailbox}
      />

      <IngressQrDialog
        open={qrSource !== null}
        onOpenChange={(open) => {
          if (!open) onCloseQr();
        }}
        url={qrSource ? publicHookUrl(qrSource.key) : ''}
        title={t('hub.network.qrTitle')}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) onCancelDelete();
        }}
        title={t('common.action.delete')}
        description={t('hub.sources.deleteConfirm', { name: deleting?.name ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
