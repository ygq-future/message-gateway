import { useEffect, useState } from 'react';
import { Check, Copy, LogOut, PlugZap, RotateCcw } from 'lucide-react';
import { cn } from '../cn';
import {
  moduleLabel,
  type ModuleConnectionsController,
} from '../federation/use-module-connections';
import type { ModulePeer, ModulePeerStatus } from '../federation/types';
import { openModule } from '../federation/registry';
import { useI18n } from '../i18n';
import { Badge } from './data-display';
import { Button, Input } from './forms';
import { ConfirmDialog, Dialog } from './overlays';

const QUICK_POLL_INTERVAL_MS = 2_000;

export interface ModuleConnectionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentId: string;
  controller: ModuleConnectionsController;
}

export interface ModuleConnectionsPanelProps {
  currentId: string;
  controller: ModuleConnectionsController;
  onRequestRevoke: (peer: ModulePeer) => void;
  onRequestRestoreLocal: () => void;
  onRequestSignOut: () => void;
}

const STATUS_TONE: Record<ModulePeerStatus, string> = {
  online: 'bg-success',
  offline: 'bg-danger',
  unknown: 'bg-border-strong',
};

function formatMoment(value: string | null | undefined, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** Rendered separately from the modal shell so static tests can assert its content. */
export function ModuleConnectionsPanel({
  currentId,
  controller,
  onRequestRevoke,
  onRequestRestoreLocal,
  onRequestSignOut,
}: ModuleConnectionsPanelProps) {
  const { t, locale } = useI18n();
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const { directory, busy, invite } = controller;
  const canRestoreLocal = directory?.localDefaultsAvailable === true;
  const direct = directory?.peers.filter((peer) => peer.id !== directory.self.id) ?? [];
  const directIds = new Set(direct.map((peer) => peer.id));
  const mediated =
    directory?.mediated?.filter(
      (peer) => peer.id !== directory.self.id && !directIds.has(peer.id),
    ) ?? [];
  const entries = directory ? [directory.self, ...direct, ...mediated] : [];
  const peerVia = (peer: ModulePeer): string | null =>
    peer.via ? moduleLabel({ id: peer.via, url: '', adminUrl: '' }, t) : null;

  const statusText = (status: ModulePeerStatus): string =>
    status === 'online'
      ? t('common.shell.status.online')
      : status === 'offline'
        ? t('common.shell.status.offline')
        : t('common.shell.status.unknown');

  const copyInvite = async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.code);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  const submitCode = () => {
    void controller.connect(code).then((connected) => {
      if (connected) setCode('');
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end gap-2">
        {directory?.updatedAt ? (
          <p className="text-xs text-fg-muted">
            {t('common.shell.updated', {
              time: formatMoment(directory.updatedAt, locale) ?? '',
            })}
          </p>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          loading={controller.loading}
          disabled={busy !== null}
          onClick={() => void controller.refresh()}
        >
          {t('common.shell.refresh')}
        </Button>
      </div>

      {controller.error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/35 bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          {controller.error}
        </div>
      ) : null}

      {controller.actionError ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/35 bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          {controller.actionError}
        </div>
      ) : null}

      {controller.notice ? (
        <div
          role="status"
          className="rounded-lg border border-success/30 bg-success-soft px-3 py-2 text-xs text-success"
        >
          {controller.notice}
        </div>
      ) : null}

      <section aria-label={t('common.shell.title')} className="flex flex-col gap-2">
        {entries.length === 0 && controller.loading ? (
          <div className="h-20 animate-pulse rounded-lg border border-border bg-subtle/60" />
        ) : null}
        {directory && entries.length <= 1 && !controller.error ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-xs text-fg-muted">
            {t('common.shell.noPeers')}
          </p>
        ) : null}
        {entries.map((peer) => {
          const isCurrent = peer.id === currentId;
          const status = peer.status ?? 'unknown';
          const pairedAt = formatMoment(peer.pairedAt, locale);
          return (
            <div
              key={peer.id}
              className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={cn('size-1.5 shrink-0 rounded-full', STATUS_TONE[status])}
                  />
                  <span className="truncate text-[13px] font-medium text-fg">
                    {moduleLabel(peer, t)}
                  </span>
                  {isCurrent ? <Badge tone="accent">{t('common.shell.current')}</Badge> : null}
                  {peer.source ? (
                    <Badge tone="neutral">
                      {peer.source === 'pair' ? t('common.shell.remote') : t('common.shell.local')}
                    </Badge>
                  ) : peerVia(peer) ? (
                    <Badge tone="neutral">
                      {t('common.shell.via', { name: peerVia(peer) ?? '' })}
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-fg-subtle">
                  {peer.adminUrl}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-fg-muted">
                  <span>{statusText(status)}</span>
                  {typeof peer.latencyMs === 'number' ? (
                    <span className="tabular-nums">{peer.latencyMs} ms</span>
                  ) : null}
                  {pairedAt ? <span>{pairedAt}</span> : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {!isCurrent ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={status === 'offline'}
                    title={status === 'offline' ? t('common.shell.openOfflineHint') : undefined}
                    onClick={() => openModule(peer.id)}
                    leadingIcon={<PlugZap className="size-3.5" aria-hidden="true" />}
                  >
                    {t('common.shell.open')}
                  </Button>
                ) : null}
                {peer.source !== undefined && !isCurrent ? (
                  <Button size="sm" variant="ghost" onClick={() => onRequestRevoke(peer)}>
                    {peer.source === 'pair'
                      ? t('common.shell.revoke')
                      : t('common.shell.removeLocal')}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </section>

      <section className="rounded-lg border border-border p-3">
        <h3 className="text-[13px] font-medium text-fg">{t('common.shell.invite.title')}</h3>
        <p className="mt-0.5 text-xs text-fg-muted">{t('common.shell.invite.hint')}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            loading={busy === 'invite'}
            onClick={() => {
              setCopied(false);
              setCopyFailed(false);
              void controller.createInvite();
            }}
          >
            {busy === 'invite'
              ? t('common.shell.invite.creating')
              : t('common.shell.invite.create')}
          </Button>
          {invite ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <code className="min-w-0 truncate rounded-md border border-border bg-subtle px-2 py-1 font-mono text-xs text-fg">
                {invite.code}
              </code>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copyInvite()}
                leadingIcon={
                  copied ? (
                    <Check className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )
                }
              >
                {copied ? t('common.shell.invite.copied') : t('common.shell.invite.copy')}
              </Button>
            </div>
          ) : null}
        </div>
        {invite ? (
          <p className="mt-1.5 text-[11px] text-fg-subtle">
            {copyFailed ? `${t('common.shell.invite.copyFailed')} · ` : null}
            {t('common.shell.invite.expires', {
              time: formatMoment(invite.expiresAt, locale) ?? '',
            })}{' '}
            · {t('common.shell.invite.oneTime')}
          </p>
        ) : null}
      </section>

      <section className="rounded-lg border border-border p-3">
        <h3 className="text-[13px] font-medium text-fg">{t('common.shell.pair.title')}</h3>
        <p className="mt-0.5 text-xs text-fg-muted">{t('common.shell.pair.hint')}</p>
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submitCode();
          }}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-fg-muted">
            <span>{t('common.shell.pair.codeLabel')}</span>
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder={t('common.shell.pair.codePlaceholder')}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <Button type="submit" size="sm" loading={busy === 'pair'}>
            {busy === 'pair' ? t('common.shell.pair.connecting') : t('common.shell.pair.connect')}
          </Button>
        </form>
      </section>

      {canRestoreLocal ? (
        <section className="rounded-lg border border-border p-3">
          <h3 className="text-[13px] font-medium text-fg">
            {t('common.shell.restoreLocal.title')}
          </h3>
          <p className="mt-0.5 text-xs text-fg-muted">{t('common.shell.restoreLocal.hint')}</p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            loading={busy === 'restore'}
            onClick={onRequestRestoreLocal}
            leadingIcon={<RotateCcw className="size-3.5" aria-hidden="true" />}
          >
            {busy === 'restore'
              ? t('common.shell.restoreLocal.restoring')
              : t('common.shell.restoreLocal.action')}
          </Button>
        </section>
      ) : null}

      <section className="rounded-lg border border-danger/30 p-3">
        <h3 className="text-[13px] font-medium text-fg">{t('common.shell.signOut.title')}</h3>
        <p className="mt-0.5 text-xs text-fg-muted">{t('common.shell.signOut.hint')}</p>
        <Button
          className="mt-2"
          size="sm"
          variant="danger"
          loading={busy === 'sign-out'}
          onClick={onRequestSignOut}
          leadingIcon={<LogOut className="size-3.5" aria-hidden="true" />}
        >
          {t('common.shell.signOut.action')}
        </Button>
      </section>
    </div>
  );
}

export function ModuleConnectionsDialog({
  open,
  onOpenChange,
  currentId,
  controller,
}: ModuleConnectionsDialogProps) {
  const { t } = useI18n();
  const [revokeTarget, setRevokeTarget] = useState<ModulePeer | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const revokeIsLocal = revokeTarget?.source !== 'pair';
  const refresh = controller.refresh;
  const refreshQuick = controller.refreshQuick;

  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshQuick();
    }, QUICK_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [open, refresh, refreshQuick]);

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('common.shell.title')}
        description={t('common.shell.description')}
        size="lg"
        footer={
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.action.close')}
          </Button>
        }
      >
        <ModuleConnectionsPanel
          currentId={currentId}
          controller={controller}
          onRequestRevoke={setRevokeTarget}
          onRequestRestoreLocal={() => setRestoreOpen(true)}
          onRequestSignOut={() => setSignOutOpen(true)}
        />
      </Dialog>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRevokeTarget(null);
        }}
        title={
          revokeIsLocal
            ? t('common.shell.removeLocalTitle', {
                name: revokeTarget?.label ?? revokeTarget?.id ?? '',
              })
            : t('common.shell.revokeTitle', {
                name: revokeTarget?.label ?? revokeTarget?.id ?? '',
              })
        }
        description={
          revokeIsLocal ? t('common.shell.removeLocalBody') : t('common.shell.revokeBody')
        }
        confirmLabel={
          revokeIsLocal ? t('common.shell.removeLocalConfirm') : t('common.shell.revokeConfirm')
        }
        variant="danger"
        loading={controller.busy === 'revoke'}
        onConfirm={async () => {
          if (!revokeTarget) return;
          const revoked = await controller.revoke(revokeTarget.id);
          if (revoked) setRevokeTarget(null);
        }}
      />

      <ConfirmDialog
        open={restoreOpen}
        onOpenChange={setRestoreOpen}
        title={t('common.shell.restoreLocal.confirmTitle')}
        description={t('common.shell.restoreLocal.confirmBody')}
        confirmLabel={t('common.shell.restoreLocal.confirm')}
        loading={controller.busy === 'restore'}
        onConfirm={async () => {
          const restored = await controller.restoreLocalDefaults();
          if (restored) setRestoreOpen(false);
        }}
      />

      <ConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        title={t('common.shell.signOut.confirmTitle')}
        description={t('common.shell.signOut.confirmBody')}
        confirmLabel={t('common.shell.signOut.confirm')}
        variant="danger"
        loading={controller.busy === 'sign-out'}
        onConfirm={() => {
          setSignOutOpen(false);
          void controller.signOutAll();
        }}
      />
    </>
  );
}
