import type { SourceAdapterType } from '@mg/shared/contracts';
import { useContext } from 'react';
import { Badge, Select, sectionPath, useI18n } from '@mg/ui';
import { Plus, Pencil } from 'lucide-react';
import { withConsoleBasePath } from '../../shared/base-path';
import { handleInAppLinkClick } from '../../shared/navigation';
import { useAiReadiness } from '../ai/ai-readiness-context';
import { parseRoutingSourceRef } from '../routing/selection';
import {
  SourceRuleContext,
  canToggleRuleSource,
  toggleRuleSource,
  type LinkedSourceRule,
} from './rules';

export interface SourceRuleLinksProps {
  sourceRef: string | null;
  adapterType?: SourceAdapterType;
  linkedRules: ReadonlyArray<LinkedSourceRule>;
  className?: string;
}

/** Lists rules linked to one source, with direct links to edit or create rules in Routing. */
export function SourceRuleLinks({
  sourceRef,
  adapterType,
  linkedRules,
  className,
}: SourceRuleLinksProps) {
  const editor = useContext(SourceRuleContext);
  const { ready } = useAiReadiness();
  const { t } = useI18n();
  if (!sourceRef) {
    return (
      <div className={className}>
        <span className="text-xs text-fg-muted">{t('hub.sources.rules.saveFirst')}</span>
      </div>
    );
  }
  const newAppPath = `${sectionPath('routing')}?sourceRef=${encodeURIComponent(sourceRef)}`;
  const newHref = withConsoleBasePath(newAppPath);
  const source = parseRoutingSourceRef(sourceRef);
  const selected = linkedRules.map(({ rule }) => rule.id);
  const resolvedAdapterType =
    source?.kind === 'webhook' ? (adapterType ?? editor?.adapterTypes.get(source.key)) : undefined;
  const options =
    editor && source
      ? editor.rules.map((rule) => {
          const active = selected.includes(rule.id);
          const editable = canToggleRuleSource(rule, source, resolvedAdapterType);
          const targets = rule.targetChannelAliases.map(
            (alias) => editor.destinations.get(alias) ?? alias,
          );
          const description = [
            !rule.enabled ? t('common.status.disabled') : null,
            t(`hub.routing.modeOption.${rule.mode}`),
            ...targets,
            !editable ? t('hub.sources.rules.locked') : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return {
            value: rule.id,
            label: rule.name,
            description,
            disabled: !editable || (!active && !ready && rule.mode !== 'direct'),
          };
        })
      : [];
  function change(next: string[]) {
    if (!editor || !source) return;
    const rule = editor.rules.find((r) => selected.includes(r.id) !== next.includes(r.id));
    if (!rule) return;
    const conditions = toggleRuleSource(rule, source, resolvedAdapterType);
    if (conditions) editor.save(rule, conditions);
  }
  const single = linkedRules.length === 1;
  return (
    <div className={['flex min-w-0 flex-wrap items-center gap-1.5', className].join(' ')}>
      {options.length ? (
        <Select
          multiple
          bulkActions={false}
          searchable
          value={selected}
          options={options}
          onValueChange={change}
          disabled={editor?.busy}
          aria-label={t('hub.sources.rules.title')}
          placeholder={t('hub.sources.rules.choose')}
          className="max-w-xs min-w-0 flex-1 basis-40"
        />
      ) : null}
      {linkedRules.map(({ rule, disabled, shared, allSources }) => (
        <div key={rule.id} className="flex min-w-0 items-center gap-1">
          <a
            href={withConsoleBasePath(
              `${sectionPath('routing')}?ruleId=${encodeURIComponent(rule.id)}`,
            )}
            onClick={(event) =>
              handleInAppLinkClick(
                event,
                `${sectionPath('routing')}?ruleId=${encodeURIComponent(rule.id)}`,
              )
            }
            title={rule.name}
            aria-label={t('common.action.edit') + ' · ' + rule.name}
            className="inline-flex min-w-0 items-center gap-1 rounded px-1 py-1 text-xs text-accent hover:bg-subtle focus-visible:outline-accent"
          >
            <Pencil className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
            {!single || !options.length ? <span className="truncate">{rule.name}</span> : null}
          </a>
          {disabled ? <Badge tone="neutral">{t('common.status.disabled')}</Badge> : null}
          {allSources ? (
            <Badge tone="neutral">{t('hub.sources.rules.allSources')}</Badge>
          ) : shared ? (
            <Badge tone="info">{t('hub.sources.rules.shared')}</Badge>
          ) : null}
        </div>
      ))}
      {!linkedRules.length && (
        <a
          href={newHref}
          onClick={(event) => handleInAppLinkClick(event, newAppPath)}
          className="inline-flex w-fit items-center gap-1 text-xs text-accent hover:underline focus-visible:outline-accent"
        >
          <Plus className="size-3" aria-hidden="true" />
          {t('hub.routing.add')}
        </a>
      )}
    </div>
  );
}
