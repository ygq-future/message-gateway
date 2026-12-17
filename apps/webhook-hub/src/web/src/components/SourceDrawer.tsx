import { DESTINATION_DRAFT_KEY } from './DestinationQuickWizard';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  CodeBlock,
  Drawer,
  FormField,
  Input,
  StickyFormActions,
  discardDrawerDraft,
  focusDrawerField,
  focusFirstInvalid,
  readDrawerDraft,
  retainDrawerDraft,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { CheckCircle2 } from 'lucide-react';
import {
  hubApi,
  HubApiError,
  type AdminSource,
  type SourceInput,
  type SourceNotificationSummary,
} from '../api';
import { publicHookUrl } from '../presentation';
import { IngressQrDialog } from './network/IngressQr';
import { SourceNotificationSection } from './SourceNotificationSection';
import { AdapterPicker } from './source/AdapterSection';
import { WebhookSettings } from './source/WebhookSettings';
import {
  initialNotifyDraft,
  notificationDraftEquals,
  planNotificationSave,
  applyNotificationPlan,
} from './source/notifications';
import {
  buildSourcePayload,
  draftFromSource,
  sourceKeyIsValid,
  generateSourceKey,
  createSourceDraft,
  sourceAuthInfo,
  type SourceDraft,
  type SourceNotificationDraft,
} from './source/model';

export interface SourceDrawerProps {
  open: boolean;
  source: AdminSource | null;
  notificationSummary?: SourceNotificationSummary;
  destinations?: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated?: (created: ChannelAliasSummary) => void;
  onOpenChange: (open: boolean) => void;
  onSaved: (source: AdminSource) => void;
}

/** Fields rendered inside the collapsed technical panel. */
const ADVANCED_FIELD_IDS: Record<string, true> = {
  'source-key': true,
  'source-mapping-content': true,
  'source-rate-limit': true,
  'source-rate-window': true,
  'source-dedup-window': true,
  'source-reply-status': true,
  'source-reply-body': true,
  'source-retention-days': true,
  'source-hmac-tolerance': true,
  'source-secret': true,
};

export function SourceDrawer({
  open,
  source,
  notificationSummary,
  destinations = [],
  onDestinationCreated = () => undefined,
  onOpenChange,
  onSaved,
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
  const [notifyDraft, setNotifyDraft] = useState<SourceNotificationDraft>(() =>
    initialNotifyDraft(notificationSummary),
  );
  const [notifyBaseline, setNotifyBaseline] = useState<SourceNotificationDraft>(() =>
    initialNotifyDraft(notificationSummary),
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [keyTouched, setKeyTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);
  const existingKeysRef = useRef<Set<string>>(new Set());
  const reportedCreatedIdRef = useRef<string | null>(null);

  const draftKey = source ? `hub:source:${source.id}` : 'hub:source:new';
  const notifyDraftKey = `${draftKey}:notify`;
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

  const discardAll = () => {
    formDraft.discard();
    discardDrawerDraft(notifyDraftKey);
  };
  const retainAll = () => {
    formDraft.retain();
    retainDrawerDraft(notifyDraftKey, notifyDraft);
  };
  const close = useDrawerCloseGuard({
    isDirty:
      formDraft.isDirty || (!created && !notificationDraftEquals(notifyBaseline, notifyDraft)),
    saving,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onClose: () => {
      if (reportCreated()) return;
      if (savedSource && savedSource !== source) onSaved(savedSource);
      else onOpenChange(false);
    },
    onDiscard: discardAll,
    onRetain: retainAll,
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
    const notifyBaselineValue = initialNotifyDraft(notificationSummary);
    setNotifyDraft(readDrawerDraft<SourceNotificationDraft>(notifyDraftKey) ?? notifyBaselineValue);
    setNotifyBaseline(notifyBaselineValue);
    setPartialError(null);
    setError(null);
    setAdvancedOpen(false);
    setKeyTouched(false);
  }, [
    open,
    draftKey,
    notifyDraftKey,
    formDraft.baselineValue,
    formDraft.restoredValue,
    source,
    notificationSummary,
  ]);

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
    if (ADVANCED_FIELD_IDS[fieldId]) setAdvancedOpen(true);
    globalThis.setTimeout(() => {
      if (!focusDrawerField(formRef.current, fieldId)) focusFirstInvalid(formRef.current);
    }, 0);
  };

  const applyNotification = async (account: AdminSource, sourceRef: string) => {
    const plan = planNotificationSave(notificationSummary, notifyBaseline, notifyDraft);
    if (plan.kind === 'none') return;
    await applyNotificationPlan(sourceRef, account.name, plan, notifyDraft);
    setNotifyBaseline(notifyDraft);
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
    if (
      notificationSummary?.kind !== 'complex' &&
      notifyDraft.enableNotify &&
      notifyDraft.targetChannelAliases.length === 0
    ) {
      setError(t('hub.routing.error.channelRequired'));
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
    setPartialError(null);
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

    const sourceRef = `webhook:${currentSource.key}`;
    const createdResult = isCreate ? { source: currentSource, secret: secret || null } : null;
    try {
      await applyNotification(currentSource, sourceRef);
      toast.notify({ tone: 'success', title: t('hub.sources.savedToast') });
      formDraft.markSaved();
      discardDrawerDraft(notifyDraftKey);
      if (createdResult) setCreated(createdResult);
      else onSaved(currentSource);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : String(err));
      if (createdResult) setCreated(createdResult);
    } finally {
      setSaving(false);
    }
  };

  const handleRetryNotify = async () => {
    if (!savedSource) return;
    setSaving(true);
    setPartialError(null);
    try {
      await applyNotification(savedSource, `webhook:${savedSource.key}`);
      toast.notify({ tone: 'success', title: t('hub.sources.savedToast') });
      formDraft.markSaved();
      discardDrawerDraft(notifyDraftKey);
      if (!created) onSaved(savedSource);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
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
              {t('hub.sources.created.title')}
            </div>
            <p className="text-xs text-fg-muted">{t('hub.sources.created.hint')}</p>
            <CodeBlock label={t('hub.sources.created.url')} code={hookUrl} language="url" />
            {createdAuth ? (
              <CodeBlock label={t('hub.sources.created.auth')} code={createdAuth} language="http" />
            ) : (
              <p className="text-xs text-fg-muted">{t('hub.sources.created.noAuth')}</p>
            )}
            {partialError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning-soft/45 px-3 py-2 text-xs"
              >
                <span>{t('hub.sources.notify.partialSaved', { error: partialError })}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={saving}
                  onClick={() => {
                    void handleRetryNotify();
                  }}
                >
                  {t('hub.sources.notify.retrySave')}
                </Button>
              </div>
            ) : null}
          </section>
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
          <section className="flex flex-col gap-3">
            <FormField label={t('hub.sources.field.name')} htmlFor="source-name" required>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.name}
                  onChange={(event) => handleNameChange(event.target.value)}
                  placeholder={t('hub.sources.field.namePlaceholder')}
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.field.format')}>
              {() => (
                <AdapterPicker
                  value={draft.adapterType}
                  onChange={(value) => patch({ adapterType: value })}
                />
              )}
            </FormField>
          </section>

          {notificationSummary?.kind === 'complex' ? (
            <p className="text-xs text-fg-muted">
              {t('hub.sources.notify.status.complex', { count: notificationSummary.rules.length })}
            </p>
          ) : (
            <SourceNotificationSection
              draft={notifyDraft}
              onChange={setNotifyDraft}
              destinations={destinations}
              onDestinationCreated={onDestinationCreated}
              isNew={!source && !savedSource}
              hasExistingRule={notificationSummary?.kind === 'simple'}
              partialSaveError={partialError}
              retrying={saving}
              onRetry={() => {
                void handleRetryNotify();
              }}
            />
          )}

          <WebhookSettings
            draft={draft}
            patch={patch}
            advancedOpen={advancedOpen}
            setAdvancedOpen={setAdvancedOpen}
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
