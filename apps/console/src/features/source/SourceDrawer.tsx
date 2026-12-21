import { DESTINATION_DRAFT_KEY } from '../destination/DestinationQuickWizard';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  CodeBlock,
  Drawer,
  FormField,
  Input,
  SecretInput,
  StickyFormActions,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { CheckCircle2, Trash2 } from 'lucide-react';
import {
  hubApi,
  HubApiError,
  type AdminSource,
  type RoutingRule,
  type SourceInput,
} from '../../api';
import { copyText, publicHookUrl } from '../../shared/presentation';
import { IngressQrDialog } from '../network/IngressQr';
import { SourceRuleLinks } from './SourceRuleLinks';
import { linkedRulesForSource, makeSourceRef, type SourceRuleLinkContext } from './rules';
import { AdapterPicker } from './AdapterSection';
import { WebhookSettings } from './WebhookSettings';
import {
  buildSourcePayload,
  draftFromSource,
  sourceKeyIsValid,
  generateSourceKey,
  createSourceDraft,
  sourceAuthInfo,
  shoutrrrUrl,
  type SourceDraft,
} from './model';

export interface SourceDrawerProps {
  open: boolean;
  source: AdminSource | null;
  rules?: ReadonlyArray<RoutingRule>;
  linkContext?: SourceRuleLinkContext;
  onOpenChange: (open: boolean) => void;
  onSaved: (source: AdminSource) => void;
  onDelete?: () => void;
}

interface SourceIdentityFieldsProps {
  name: string;
  enabled: boolean;
  adapterType: SourceDraft['adapterType'];
  onNameChange: (value: string) => void;
  onEnabledChange: (enabled: boolean) => void;
  onAdapterTypeChange: (adapterType: SourceDraft['adapterType']) => void;
}

/** Primary identity row: enabled state sits inline with the name input. */
export function SourceIdentityFields({
  name,
  enabled,
  adapterType,
  onNameChange,
  onEnabledChange,
  onAdapterTypeChange,
}: SourceIdentityFieldsProps) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-end gap-3">
        <FormField
          className="min-w-0 flex-1"
          label={t('hub.sources.field.name')}
          htmlFor="source-name"
          required
        >
          {({ id }) => (
            <Input
              id={id}
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              placeholder={t('hub.sources.field.namePlaceholder')}
            />
          )}
        </FormField>
        <Switch
          id="source-enabled"
          checked={enabled}
          onCheckedChange={onEnabledChange}
          label={t('hub.sources.field.enabled')}
          className="min-h-8 shrink-0"
        />
      </div>
      <FormField label={t('hub.sources.field.format')}>
        {() => <AdapterPicker value={adapterType} onChange={onAdapterTypeChange} />}
      </FormField>
    </section>
  );
}

function ShoutrrrAddress({ url }: { url: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const [failed, setFailed] = useState(false);
  return (
    <FormField label="Shoutrrr URL" hint={t('hub.sources.shoutrrr.hint')}>
      {({ id }) => (
        <>
          <div className="flex items-center gap-2">
            <SecretInput
              id={id}
              readOnly
              value={url}
              onFocus={(event) => event.target.select()}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              size="sm"
              onClick={() => {
                void copyText(url).then((copied) => {
                  setFailed(!copied);
                  if (copied) toast.notify({ tone: 'success', title: t('hub.sources.urlCopied') });
                });
              }}
            >
              {t('hub.sources.action.copyUrl')}
            </Button>
          </div>
          {failed ? (
            <p role="alert" className="text-xs text-danger">
              {t('hub.sources.shoutrrr.copyFailed')}
            </p>
          ) : null}
        </>
      )}
    </FormField>
  );
}

export function SourceDrawer({
  open,
  source,
  rules = [],
  linkContext = new Map(),
  onOpenChange,
  onSaved,
  onDelete,
}: SourceDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [newBaseline] = useState<SourceDraft>(() =>
    source ? draftFromSource(source) : createSourceDraft(),
  );
  const [savedSource, setSavedSource] = useState<AdminSource | null>(source);
  const [created, setCreated] = useState<{ source: AdminSource; secret: string | null } | null>(
    null,
  );
  const [draft, setDraft] = useState<SourceDraft>(() =>
    source ? draftFromSource(source) : newBaseline,
  );
  const [keyTouched, setKeyTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);
  const existingKeysRef = useRef<Set<string>>(new Set());
  const reportedCreatedIdRef = useRef<string | null>(null);

  const draftKey = source ? `hub:source:${source.id}` : 'hub:source:new';
  const baseline = useMemo(
    () => (source ? draftFromSource(source) : newBaseline),
    [source, newBaseline],
  );
  const formDraft = useDrawerDraft({ key: draftKey, baseline, value: draft, enabled: open });

  const reportCreated = (): boolean => {
    if (!created || reportedCreatedIdRef.current === created.source.id) return false;
    reportedCreatedIdRef.current = created.source.id;
    onSaved(created.source);
    return true;
  };

  const close = useDrawerCloseGuard({
    isDirty: formDraft.isDirty,
    saving,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onClose: () => {
      if (reportCreated()) return;
      if (savedSource && savedSource !== source) onSaved(savedSource);
      else onOpenChange(false);
    },
    onDiscard: formDraft.discard,
    onRetain: formDraft.retain,
  });

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current === draftKey) return;
    initializedKeyRef.current = draftKey;
    setSavedSource(source);
    setCreated(null);
    setDraft(formDraft.restoredValue ?? formDraft.baselineValue);
    setError(null);
    setKeyTouched(false);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue, source]);

  const patch = (next: Partial<SourceDraft>) => setDraft((prev) => ({ ...prev, ...next }));
  const handleNameChange = (value: string) => {
    setDraft((prev) => ({
      ...prev,
      name: value,
      ...(source || keyTouched ? {} : { key: generateSourceKey(value, existingKeysRef.current) }),
    }));
  };

  const regenerateKey = () => {
    setKeyTouched(true);
    patch({ key: generateSourceKey(draft.name, existingKeysRef.current) });
  };

  const fail = (message: string, fieldId: string) => {
    setError(message);
    globalThis.setTimeout(() => {
      const container = formRef.current;
      const target = container?.querySelector<HTMLElement>(`[id="${fieldId}"]`);
      for (
        let node = target?.parentElement;
        node && node !== container;
        node = node.parentElement
      ) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      if (!focusDrawerField(container, fieldId)) focusFirstInvalid(container);
    }, 0);
  };

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    if (!draft.name.trim()) {
      fail(t('hub.sources.error.nameRequired'), 'source-name');
      return;
    }
    let key = draft.key.trim();
    if (!source) {
      if (!key || existingKeysRef.current.has(key)) {
        key = generateSourceKey(draft.name, existingKeysRef.current);
        patch({ key });
      }
      if (!sourceKeyIsValid(key)) {
        fail(t('hub.sources.error.keyInvalid'), 'source-key');
        return;
      }
    }
    const numericFields = [
      { id: 'source-rate-limit', value: Number(draft.rateLimit) },
      { id: 'source-rate-window', value: Number(draft.rateWindow) },
      { id: 'source-dedup-window', value: Number(draft.dedupWindow) },
      { id: 'source-reply-status', value: Number(draft.replyStatus) },
      { id: 'source-retention-days', value: Number(draft.rawRetentionDays) },
      { id: 'source-hmac-tolerance', value: Number(draft.hmac.timestampToleranceSeconds) },
    ];
    const invalidNumber = numericFields.find((field) => !Number.isInteger(field.value));
    if (invalidNumber) {
      fail(t('hub.sources.error.number'), invalidNumber.id);
      return;
    }
    if (
      (draft.adapterType === 'generic_json' || draft.adapterType === 'generic_form') &&
      !draft.mapping.contentPath.trim()
    ) {
      fail(t('hub.sources.error.contentPathRequired'), 'source-mapping-content');
      return;
    }
    let replyBody: unknown = draft.replyBody;
    if (draft.replyBodyType === 'json') {
      try {
        replyBody = JSON.parse(draft.replyBody);
      } catch {
        fail(t('hub.sources.error.json'), 'source-reply-body');
        return;
      }
    }

    setSaving(true);
    const isCreate = !savedSource;
    let currentSource: AdminSource | null = savedSource;
    let secret = draft.secret.trim();
    try {
      if (currentSource) {
        const payload = buildSourcePayload({ ...draft, key: currentSource.key }, replyBody);
        const { key: _key, ...patchBody } = payload;
        const updated = await hubApi.updateSource(currentSource.id, patchBody);
        currentSource = updated.source;
      } else {
        if (draft.authType !== 'none' && !secret) {
          secret = (await hubApi.generateSecret()).secret;
        }
        const payload: SourceInput = buildSourcePayload({ ...draft, key, secret }, replyBody);
        let createdKey = key;
        try {
          currentSource = (await hubApi.createSource(payload)).source;
        } catch (err) {
          if (keyTouched || !(err instanceof HubApiError) || err.status !== 409) throw err;
          existingKeysRef.current.add(key);
          createdKey = generateSourceKey(draft.name, existingKeysRef.current);
          currentSource = (await hubApi.createSource({ ...payload, key: createdKey })).source;
        }
        if (createdKey !== draft.key) setDraft((prev) => ({ ...prev, key: createdKey }));
      }
      setSavedSource(currentSource);
    } catch (err) {
      if (err instanceof HubApiError && err.issues && err.issues.length > 0) {
        const issue = err.issues[0];
        setError(issue ? `${err.message}: ${issue.path} ${issue.message}` : err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      setSaving(false);
      return;
    }

    toast.notify({ tone: 'success', title: t('hub.sources.savedToast') });
    formDraft.markSaved();
    if (isCreate || (draft.adapterType === 'shoutrrr' && secret))
      setCreated({ source: currentSource, secret: secret || null });
    else onSaved(currentSource);
    setSaving(false);
  };

  const hookUrl = publicHookUrl(created?.source.key ?? (draft.key.trim() || 'your-source-key'));

  const createdAuth = created ? sourceAuthInfo(created.source.auth, created.secret) : null;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={source ? t('hub.sources.editTitle') : t('hub.sources.addWebhook')}
    >
      {created ? (
        <div className="flex flex-col gap-4">
          <section className="flex flex-col gap-3 rounded-lg border border-success/40 bg-success-soft/25 p-3.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
              {t(source ? 'hub.sources.savedToast' : 'hub.sources.created.title')}
            </div>
            {draft.adapterType === 'shoutrrr' && created.secret ? (
              <ShoutrrrAddress url={shoutrrrUrl(hookUrl, created.secret)} />
            ) : (
              <>
                <p className="text-xs text-fg-muted">{t('hub.sources.created.hint')}</p>
                <CodeBlock label={t('hub.sources.created.url')} code={hookUrl} language="url" />
                {createdAuth ? (
                  <CodeBlock
                    label={t('hub.sources.created.auth')}
                    code={createdAuth}
                    language="http"
                  />
                ) : (
                  <p className="text-xs text-fg-muted">{t('hub.sources.created.noAuth')}</p>
                )}
              </>
            )}
          </section>
          <SourceRuleLinks
            sourceRef={makeSourceRef('webhook', created.source.key)}
            webhookType={created.source.sourceType}
            linkedRules={linkedRulesForSource(
              rules,
              makeSourceRef('webhook', created.source.key),
              new Map([[created.source.key, created.source.sourceType]]),
            )}
          />
          <StickyFormActions>
            <Button type="button" onClick={() => reportCreated()}>
              {t('hub.sources.created.done')}
            </Button>
          </StickyFormActions>
        </div>
      ) : (
        <form
          ref={formRef}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void handleSave(event);
          }}
        >
          <SourceIdentityFields
            name={draft.name}
            enabled={draft.enabled}
            adapterType={draft.adapterType}
            onNameChange={handleNameChange}
            onEnabledChange={(enabled) => patch({ enabled })}
            onAdapterTypeChange={(adapterType) =>
              patch(
                adapterType === 'shoutrrr'
                  ? { adapterType, authType: 'bearer', mode: 'pipeline', trustedInternal: false }
                  : { adapterType },
              )
            }
          />

          <SourceRuleLinks
            sourceRef={source ? makeSourceRef('webhook', source.key) : null}
            linkedRules={
              source
                ? linkedRulesForSource(rules, makeSourceRef('webhook', source.key), linkContext)
                : []
            }
          />

          <WebhookSettings
            draft={draft}
            patch={patch}
            source={source}
            hookUrl={hookUrl}
            setKeyTouched={setKeyTouched}
            regenerateKey={regenerateKey}
            setQrOpen={setQrOpen}
          />

          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}

          <StickyFormActions>
            {source && onDelete ? (
              <Button
                type="button"
                variant="danger"
                className="mr-auto"
                leadingIcon={<Trash2 className="size-3.5" />}
                disabled={saving}
                onClick={onDelete}
              >
                {t('common.action.delete')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={close} disabled={saving}>
              {t('common.action.cancel')}
            </Button>
            <Button type="submit" loading={saving}>
              {t('common.action.save')}
            </Button>
          </StickyFormActions>
        </form>
      )}
      <IngressQrDialog
        open={qrOpen}
        onOpenChange={setQrOpen}
        url={hookUrl}
        title={t('hub.network.qrTitle')}
      />
    </Drawer>
  );
}
