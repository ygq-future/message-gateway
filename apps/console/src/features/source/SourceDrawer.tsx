import type { AdminSource, RoutingRule, SourceInput } from '@mg/shared/contracts';
import { api, HubApiError } from '../../api';
import { DESTINATION_DRAFT_KEY } from '../destination/DestinationQuickWizard';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  CodeBlock,
  FormDrawer,
  FormField,
  Input,
  SecretInput,
  StickyFormActions,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerForm,
  useI18n,
  useToast,
} from '@mg/ui';
import { CheckCircle2, Trash2 } from 'lucide-react';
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
  keyFromSourceName,
  createSourceDraft,
  sourceAuthInfo,
  shoutrrrUrl,
  type SourceDraft,
} from './model';
import { errorMessage } from '../../shared/error-message';

const SOURCE_FORM_ID = 'source-drawer-form';

export interface SourceDrawerProps {
  open: boolean;
  source: AdminSource | null;
  openAdvanced?: boolean;
  rules?: ReadonlyArray<RoutingRule>;
  linkContext?: SourceRuleLinkContext;
  onOpenChange: (open: boolean) => void;
  onSourceCommitted?: (source: AdminSource, previousKey?: string) => void;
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
      <FormField label={t('hub.sources.field.format')} asGroup>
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
  openAdvanced = false,
  rules = [],
  linkContext = new Map(),
  onOpenChange,
  onSourceCommitted,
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
  const [qrOpen, setQrOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const existingKeysRef = useRef<Set<string>>(new Set());
  const reportedCreatedIdRef = useRef<string | null>(null);

  const draftKey = source ? `hub:source:${source.id}` : 'hub:source:new';
  const baseline = useMemo(
    () => (source ? draftFromSource(source) : newBaseline),
    [source, newBaseline],
  );

  const reportCreated = (): boolean => {
    if (!created || reportedCreatedIdRef.current === created.source.id) return false;
    reportedCreatedIdRef.current = created.source.id;
    onSaved(created.source);
    return true;
  };

  const fail = (message: string, fieldId: string) => {
    form.setError(message);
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

  const form = useDrawerForm<SourceDraft>({
    draftKey,
    open,
    isNew: source === null,
    baseline,
    value: draft,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onInitialize: (initial) => {
      setSavedSource(source);
      setCreated(null);
      setDraft(initial);
      setKeyTouched(false);
    },
    onClose: () => {
      if (reportCreated()) return;
      if (savedSource && savedSource !== source) onSaved(savedSource);
      else onOpenChange(false);
    },
    onSubmit: async () => {
      if (!draft.name.trim()) {
        fail(t('hub.sources.error.nameRequired'), 'source-name');
        return;
      }
      let key = draft.key.trim();
      if (!source && (!key || existingKeysRef.current.has(key))) {
        key = generateSourceKey(draft.name, existingKeysRef.current);
        patch({ key });
      }
      if (!sourceKeyIsValid(key)) {
        fail(t('hub.sources.error.keyInvalid'), 'source-key');
        return;
      }
      const hmacNeedsTimestamp =
        draft.authType === 'hmac' &&
        (draft.hmac.payloadMode === 'raw-body+ts' || draft.hmac.requireTimestamp);
      const numericFields = [
        { id: 'source-rate-limit', value: Number(draft.rateLimit) },
        { id: 'source-rate-window', value: Number(draft.rateWindow) },
        { id: 'source-dedup-window', value: Number(draft.dedupWindow) },
        { id: 'source-reply-status', value: Number(draft.replyStatus) },
        ...(hmacNeedsTimestamp
          ? [{ id: 'source-hmac-tolerance', value: Number(draft.hmac.timestampToleranceSeconds) }]
          : []),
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

      const isCreate = !savedSource;
      const previousKey = savedSource?.key;
      let currentSource: AdminSource | null = savedSource;
      let secret = draft.secret.trim();
      if (currentSource) {
        const keyChanged = key !== currentSource.key;
        if (
          draft.authType !== 'none' &&
          !secret &&
          (!currentSource.hasAuthSecret || (draft.adapterType === 'shoutrrr' && keyChanged))
        ) {
          secret = (await api.sources.generateSecret()).secret;
        }
        const payload = buildSourcePayload({ ...draft, key, secret }, replyBody);
        const { key: nextKey, ...rest } = payload;
        const patchBody = nextKey !== currentSource.key ? { ...rest, key: nextKey } : rest;
        const updated = await api.sources.update(currentSource.id, patchBody);
        currentSource = updated.source;
      } else {
        if (draft.authType !== 'none' && !secret) {
          secret = (await api.sources.generateSecret()).secret;
        }
        const payload: SourceInput = buildSourcePayload({ ...draft, key, secret }, replyBody);
        let createdKey = key;
        try {
          currentSource = (await api.sources.create(payload)).source;
        } catch (err) {
          if (keyTouched || !(err instanceof HubApiError) || err.status !== 409) throw err;
          existingKeysRef.current.add(key);
          createdKey = generateSourceKey(draft.name, existingKeysRef.current);
          currentSource = (await api.sources.create({ ...payload, key: createdKey })).source;
        }
        if (createdKey !== draft.key) setDraft((prev) => ({ ...prev, key: createdKey }));
      }
      setSavedSource(currentSource);
      toast.notify({ tone: 'success', title: t('hub.sources.savedToast') });
      const normalizedDraft = draftFromSource(currentSource);
      setDraft(normalizedDraft);
      form.markSaved(normalizedDraft);
      if (isCreate || (draft.adapterType === 'shoutrrr' && secret)) {
        onSourceCommitted?.(currentSource, previousKey);
        setCreated({ source: currentSource, secret: secret || null });
      } else {
        onSourceCommitted?.(currentSource, previousKey);
        onSaved(currentSource);
      }
    },
    onError: (err) => {
      if (err instanceof HubApiError && err.issues && err.issues.length > 0) {
        const issue = err.issues[0];
        return issue ? `${err.message}: ${issue.path} ${issue.message}` : err.message;
      }
      return errorMessage(err);
    },
  });
  const saving = form.submitting;

  useEffect(() => {
    if (!open || !openAdvanced) return;
    const timer = globalThis.setTimeout(() => {
      focusDrawerField(formRef.current, 'source-secret');
    }, 0);
    return () => globalThis.clearTimeout(timer);
  }, [open, openAdvanced]);

  const patch = (next: Partial<SourceDraft>) => setDraft((prev) => ({ ...prev, ...next }));
  const handleNameChange = (value: string) => {
    setDraft((prev) => ({
      ...prev,
      name: value,
      ...(source || keyTouched ? {} : { key: generateSourceKey(value, existingKeysRef.current) }),
    }));
  };

  const followNameKey = () => {
    const taken = new Set(linkContext.keys());
    for (const existing of existingKeysRef.current) taken.add(existing);
    if (source) taken.delete(source.key);
    setKeyTouched(true);
    patch({ key: keyFromSourceName(draft.name, taken) });
  };

  const regenerateKey = () => {
    setKeyTouched(true);
    patch({ key: generateSourceKey(draft.name, existingKeysRef.current) });
  };

  const handleSave = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.submit();
  };

  const hookUrl = publicHookUrl(created?.source.key ?? (draft.key.trim() || 'your-source-key'));

  const createdAuth = created ? sourceAuthInfo(created.source.auth, created.secret) : null;

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={form.close}
      formId={SOURCE_FORM_ID}
      saving={saving}
      submitDisabled={!form.canSubmit}
      error={form.error}
      hideFooter={created !== null}
      title={source ? t('hub.sources.editTitle') : t('hub.sources.addWebhook')}
      footerLeading={
        source && onDelete ? (
          <Button
            type="button"
            variant="danger"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={saving}
            onClick={onDelete}
          >
            {t('common.action.delete')}
          </Button>
        ) : undefined
      }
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
            adapterType={created.source.adapter.type}
            linkedRules={linkedRulesForSource(
              rules,
              makeSourceRef('webhook', created.source.key),
              new Map([[created.source.key, created.source.adapter.type]]),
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
          id={SOURCE_FORM_ID}
          ref={formRef}
          className="flex flex-col gap-3"
          onSubmit={handleSave}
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
            openAdvanced={openAdvanced}
            setKeyTouched={setKeyTouched}
            followNameKey={followNameKey}
            regenerateKey={regenerateKey}
            setQrOpen={setQrOpen}
          />
        </form>
      )}
      <IngressQrDialog
        open={qrOpen}
        onOpenChange={setQrOpen}
        url={hookUrl}
        title={t('hub.network.qrTitle')}
      />
    </FormDrawer>
  );
}
