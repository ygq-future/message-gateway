import { useState, type SubmitEvent } from 'react';
import {
  Button,
  CodeBlock,
  Drawer,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  Textarea,
  useI18n,
  useToast,
} from '@mg/ui';
import { hubApi, HubApiError, type AdminSource, type SourceInput, type SourceType } from '../api';
import { publicHookUrl } from '../presentation';
import { AdapterSection } from './source/AdapterSection';
import { AuthSection } from './source/AuthSection';
import { buildSourcePayload, draftFromSource, emptyDraft, type SourceDraft } from './source/model';

export interface SourceDrawerProps {
  open: boolean;
  source: AdminSource | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (source: AdminSource) => void;
}

export function SourceDrawer({ open, source, onOpenChange, onSaved }: SourceDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<SourceDraft>(() =>
    source ? draftFromSource(source) : emptyDraft(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (next: Partial<SourceDraft>) => setDraft((prev) => ({ ...prev, ...next }));
  const patchHmac = (next: Partial<SourceDraft['hmac']>) =>
    setDraft((prev) => ({ ...prev, hmac: { ...prev.hmac, ...next } }));
  const patchMapping = (next: Partial<SourceDraft['mapping']>) =>
    setDraft((prev) => ({ ...prev, mapping: { ...prev.mapping, ...next } }));

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (!draft.name.trim()) {
      setError(t('hub.sources.error.nameRequired'));
      return;
    }
    if (!source && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(draft.key.trim())) {
      setError(t('hub.sources.error.keyInvalid'));
      return;
    }
    const numbers = [
      Number(draft.rateLimit),
      Number(draft.rateWindow),
      Number(draft.dedupWindow),
      Number(draft.replyStatus),
      Number(draft.rawRetentionDays),
      Number(draft.hmac.timestampToleranceSeconds),
    ];
    if (numbers.some((value) => !Number.isInteger(value))) {
      setError(t('hub.sources.error.number'));
      return;
    }
    if (draft.authType !== 'none' && !source && !draft.secret.trim()) {
      setError(t('hub.sources.error.secretRequired'));
      return;
    }
    if (
      (draft.adapterType === 'generic_json' || draft.adapterType === 'generic_form') &&
      !draft.mapping.contentPath.trim()
    ) {
      setError(t('hub.sources.error.contentPathRequired'));
      return;
    }

    let replyBody: unknown = draft.replyBody;
    if (draft.replyBodyType === 'json') {
      try {
        replyBody = JSON.parse(draft.replyBody);
      } catch {
        setError(t('hub.sources.error.json'));
        return;
      }
    }

    const payload: SourceInput = buildSourcePayload(draft, replyBody);

    setSaving(true);
    try {
      let saved;
      if (source) {
        const { key: _key, ...patch } = payload;
        saved = await hubApi.updateSource(source.id, patch);
      } else {
        saved = await hubApi.createSource(payload);
      }
      toast.notify({ tone: 'success', title: t('hub.sources.savedToast') });
      onSaved(saved.source);
    } catch (err) {
      if (err instanceof HubApiError && err.issues && err.issues.length > 0) {
        const issue = err.issues[0];
        setError(issue ? `${err.message}: ${issue.path} ${issue.message}` : err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const hookUrl = publicHookUrl(draft.key.trim() || 'your-source-key');
  const sourceTypeOptions: Array<{ value: SourceType; label: string }> = [
    { value: 'webhook', label: t('hub.sources.type.webhook') },
    { value: 'sms', label: t('hub.sources.type.sms') },
    { value: 'email', label: t('hub.sources.type.email') },
    { value: 'custom', label: t('hub.sources.type.custom') },
  ];

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={source ? t('hub.sources.editTitle') : t('hub.sources.add')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSave(event);
        }}
      >
        <section className="grid grid-cols-1 gap-3">
          <FormField label={t('hub.sources.field.name')} required>
            {({ id }) => (
              <Input
                id={id}
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value })}
                placeholder={t('hub.sources.field.namePlaceholder')}
              />
            )}
          </FormField>
          <FormField
            label={t('hub.sources.field.key')}
            hint={source ? undefined : t('hub.sources.field.keyHint')}
            required={!source}
          >
            {({ id }) => (
              <Input
                id={id}
                value={draft.key}
                disabled={Boolean(source)}
                onChange={(event) => patch({ key: event.target.value })}
                placeholder={t('hub.sources.field.keyPlaceholder')}
                className="font-mono"
              />
            )}
          </FormField>
          <CodeBlock label={t('hub.sources.guide.urlLabel')} code={hookUrl} language="url" />
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <Switch
            checked={draft.enabled}
            onCheckedChange={(checked) => patch({ enabled: checked })}
            label={t('hub.sources.field.enabled')}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.sources.field.sourceType')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.sourceType}
                  options={sourceTypeOptions}
                  onValueChange={(value) => patch({ sourceType: value })}
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.field.mode')} hint={t('hub.sources.modeHint')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.mode}
                  options={[
                    { value: 'pipeline', label: t('hub.sources.mode.pipeline') },
                    { value: 'reply', label: t('hub.sources.mode.reply') },
                  ]}
                  onValueChange={(value) => patch({ mode: value })}
                />
              )}
            </FormField>
          </div>
        </section>

        <AdapterSection draft={draft} patch={patch} patchMapping={patchMapping} hookUrl={hookUrl} />

        <AuthSection draft={draft} isEdit={Boolean(source)} patch={patch} patchHmac={patchHmac} />

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold text-fg">{t('hub.sources.rate.title')}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.sources.rate.limit')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.rateLimit}
                  inputMode="numeric"
                  onChange={(event) => patch({ rateLimit: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.rate.window')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.rateWindow}
                  inputMode="numeric"
                  onChange={(event) => patch({ rateWindow: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold text-fg">{t('hub.sources.dedup.title')}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.sources.dedup.window')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.dedupWindow}
                  inputMode="numeric"
                  onChange={(event) => patch({ dedupWindow: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField
              label={t('hub.sources.dedup.header')}
              hint={t('hub.sources.dedup.headerHint')}
            >
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.dedupHeaderName}
                  onChange={(event) => patch({ dedupHeaderName: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
          </div>
        </section>

        {draft.mode === 'reply' ? (
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
            <h3 className="text-sm font-semibold text-fg">{t('hub.sources.reply.title')}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('hub.sources.reply.status')}>
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.replyStatus}
                    inputMode="numeric"
                    onChange={(event) => patch({ replyStatus: event.target.value })}
                    className="font-mono"
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.reply.bodyType')}>
                {({ id }) => (
                  <Select
                    id={id}
                    value={draft.replyBodyType}
                    options={[
                      { value: 'json', label: t('hub.sources.reply.bodyType.json') },
                      { value: 'text', label: t('hub.sources.reply.bodyType.text') },
                    ]}
                    onValueChange={(value) => patch({ replyBodyType: value })}
                  />
                )}
              </FormField>
            </div>
            <FormField label={t('hub.sources.reply.body')} hint={t('hub.sources.reply.bodyHint')}>
              {({ id }) => (
                <Textarea
                  id={id}
                  value={draft.replyBody}
                  onChange={(event) => patch({ replyBody: event.target.value })}
                  rows={4}
                  className="min-h-20 font-mono text-xs"
                />
              )}
            </FormField>
          </section>
        ) : null}

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold text-fg">{t('hub.sources.retain.title')}</h3>
          <Switch
            checked={draft.retainRawPayload}
            onCheckedChange={(checked) => patch({ retainRawPayload: checked })}
            label={t('hub.sources.retain.enabled')}
            description={t('hub.sources.retain.enabledHint')}
          />
          {draft.retainRawPayload ? (
            <FormField label={t('hub.sources.retain.days')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.rawRetentionDays}
                  inputMode="numeric"
                  onChange={(event) => patch({ rawRetentionDays: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
          ) : null}
        </section>

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <StickyFormActions>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.action.cancel')}
          </Button>
          <Button type="submit" loading={saving}>
            {t('common.action.save')}
          </Button>
        </StickyFormActions>
      </form>
    </Drawer>
  );
}
