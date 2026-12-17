import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Badge, Button, Switch, type TableColumn, useI18n } from '@mg/ui';
import { Pencil, RefreshCw, Send, Trash2 } from 'lucide-react';
import type { GatewayProviderAccount } from '../../api';
import { TARGET_TYPE_KEYS, PROVIDER_TYPE_KEYS } from './model';
export function useDestinationColumns({
  providers,
  busyId,
  testingId,
  toggleEnabled,
  testPush,
  openGroupEditor,
  setSwitchTarget,
  setSwitchProviderId,
  setRenameTarget,
  setRenameValue,
  setDeleting,
}: {
  providers: GatewayProviderAccount[];
  busyId: string | null;
  testingId: string | null;
  toggleEnabled: (d: ChannelAliasSummary, v: boolean) => Promise<void>;
  testPush: (d: ChannelAliasSummary) => Promise<void>;
  openGroupEditor: (d: ChannelAliasSummary) => void;
  setSwitchTarget: (d: ChannelAliasSummary) => void;
  setSwitchProviderId: (id: string) => void;
  setRenameTarget: (d: ChannelAliasSummary) => void;
  setRenameValue: (name: string) => void;
  setDeleting: (d: ChannelAliasSummary) => void;
}) {
  const { t } = useI18n();
  const statusBadge = (row: ChannelAliasSummary) => {
    const status = !row.enabled ? 'disabled' : (row.status ?? 'active');
    const tone =
      status === 'active'
        ? 'success'
        : status === 'empty'
          ? 'warning'
          : status === 'invalid'
            ? 'danger'
            : 'neutral';
    return (
      <Badge tone={tone} dot>
        {t(`hub.dest.status.${status}`)}
      </Badge>
    );
  };

  const targetSummary = (row: ChannelAliasSummary): string => {
    const first = row.targets?.[0];
    if (!first) return '—';
    const where = first.label ?? `${t(TARGET_TYPE_KEYS[first.targetType])} ${first.targetId}`;
    return `${where} · ${t(PROVIDER_TYPE_KEYS[first.providerType])} · ${first.accountName}`;
  };

  const destinationColumns: TableColumn<ChannelAliasSummary>[] = [
    {
      key: 'name',
      header: t('hub.dest.col.name'),
      mobilePrimary: true,
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-fg">{row.displayName}</span>
            {statusBadge(row)}
          </div>
        </div>
      ),
    },
    {
      key: 'target',
      header: t('hub.dest.col.target'),
      cell: (row) => (
        <span className="block truncate text-xs text-fg-muted" title={targetSummary(row)}>
          {targetSummary(row)}
        </span>
      ),
    },
    {
      key: 'enabled',
      header: t('hub.routing.field.enabled'),
      cell: (row) => (
        <Switch
          checked={row.enabled}
          disabled={busyId === row.id}
          onCheckedChange={(checked) => {
            void toggleEnabled(row, checked);
          }}
          aria-label={row.displayName}
        />
      ),
    },
    {
      key: 'actions',
      header: t('hub.dest.col.actions'),
      isAction: true,
      cell: (row) => {
        const first = row.targets?.[0];
        const samePlatformProviders = first
          ? providers.filter((p) => p.providerType === first.providerType && p.enabled)
          : [];
        return (
          <div className="flex items-center justify-end gap-0.5">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`${t('hub.dest.action.test')} · ${row.displayName}`}
              title={t('hub.dest.action.test')}
              loading={testingId === row.id}
              leadingIcon={<Send className="size-3.5" />}
              onClick={() => {
                void testPush(row);
              }}
            />
            {first?.bindingId && samePlatformProviders.length > 0 ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={`${t('hub.dest.action.switchBot')} · ${row.displayName}`}
                title={t('hub.dest.action.switchBot')}
                onClick={() => {
                  setSwitchTarget(row);
                  const alt = samePlatformProviders.find((p) => p.name !== first.accountName);
                  setSwitchProviderId(alt?.id ?? samePlatformProviders[0]!.id);
                }}
              >
                <RefreshCw className="size-3.5" />
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`${t('hub.dest.action.rename')} · ${row.displayName}`}
              title={t('hub.dest.action.rename')}
              onClick={() => {
                setRenameTarget(row);
                setRenameValue(row.displayName);
              }}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`${t('hub.dest.action.delete')} · ${row.displayName}`}
              title={t('hub.dest.action.delete')}
              onClick={() => setDeleting(row)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        );
      },
    },
  ];

  const groupColumns: TableColumn<ChannelAliasSummary>[] = [
    {
      key: 'name',
      header: t('hub.dest.col.name'),
      mobilePrimary: true,
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-fg">{row.displayName}</span>
            <Badge tone="neutral">
              {t('hub.routing.destKindCollection', {
                count: (row.allTargets ?? row.targets).length,
              })}
            </Badge>
            {statusBadge(row)}
          </div>
          <span className="truncate text-[11px] text-fg-muted">
            {(row.allTargets ?? row.targets)
              .map((tgt) => tgt.label ?? `${tgt.targetType}:${tgt.targetId}`)
              .join(', ')}
          </span>
        </div>
      ),
    },
    {
      key: 'enabled',
      header: t('hub.routing.field.enabled'),
      cell: (row) => (
        <Switch
          checked={row.enabled}
          disabled={busyId === row.id}
          onCheckedChange={(checked) => {
            void toggleEnabled(row, checked);
          }}
          aria-label={row.displayName}
        />
      ),
    },
    {
      key: 'actions',
      header: t('hub.dest.col.actions'),
      isAction: true,
      cell: (row) => (
        <div className="flex items-center justify-end gap-0.5">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('hub.dest.action.test')} · ${row.displayName}`}
            title={t('hub.dest.action.test')}
            loading={testingId === row.id}
            leadingIcon={<Send className="size-3.5" />}
            onClick={() => {
              void testPush(row);
            }}
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('common.action.edit')} · ${row.displayName}`}
            title={t('common.action.edit')}
            onClick={() => openGroupEditor(row)}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('hub.dest.action.delete')} · ${row.displayName}`}
            title={t('hub.dest.action.delete')}
            onClick={() => setDeleting(row)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ),
    },
  ];
  return { destinationColumns, groupColumns };
}
