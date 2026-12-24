import type { SourceAuth } from '@mg/shared/contracts';
import { api } from '../../api';
import {
  Button,
  FormField,
  Input,
  SecretInput,
  Select,
  Switch,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { ChevronDown } from 'lucide-react';
import type { HmacDraft, SourceDraft } from './model';

export interface AuthSectionProps {
  draft: SourceDraft;
  isEdit: boolean;
  patch: (next: Partial<SourceDraft>) => void;
  patchHmac: (next: Partial<HmacDraft>) => void;
}

function HmacSettingsSection({
  hmac,
  patchHmac,
}: {
  hmac: HmacDraft;
  patchHmac: (next: Partial<HmacDraft>) => void;
}) {
  const { t } = useI18n();
  const isBodyTs = hmac.payloadMode === 'raw-body+ts';
  const showTimestamp = isBodyTs || hmac.requireTimestamp;
  const concatFormula =
    hmac.timestampOrder === 'ts-first'
      ? `<timestamp>${hmac.timestampSeparator}<rawBody>`
      : `<rawBody>${hmac.timestampSeparator}<timestamp>`;

  return (
    <details className="group/hmac rounded-md border border-border bg-subtle/40">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-1.5 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
        <span>{t('hub.sources.auth.hmacAdvanced')}</span>
        <ChevronDown
          className="size-3.5 shrink-0 text-fg-muted transition-transform group-open/hmac:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="flex flex-col gap-3 border-t border-border p-2.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('hub.sources.auth.algorithm')}>
            {({ id }) => (
              <Select
                id={id}
                value={hmac.algorithm}
                options={[
                  { value: 'sha256', label: 'SHA-256' },
                  { value: 'sha512', label: 'SHA-512' },
                  { value: 'sha1', label: 'SHA-1' },
                ]}
                onValueChange={(value) => patchHmac({ algorithm: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.encoding')}>
            {({ id }) => (
              <Select
                id={id}
                value={hmac.encoding}
                options={[
                  { value: 'hex', label: 'hex' },
                  { value: 'base64', label: 'base64' },
                ]}
                onValueChange={(value) => patchHmac({ encoding: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.payloadMode')}>
            {({ id }) => (
              <Select
                id={id}
                value={hmac.payloadMode}
                options={[
                  { value: 'raw-body', label: t('hub.sources.auth.payloadMode.rawBody') },
                  { value: 'raw-body+ts', label: t('hub.sources.auth.payloadMode.rawBodyTs') },
                  { value: 'query', label: t('hub.sources.auth.payloadMode.query') },
                  { value: 'header', label: t('hub.sources.auth.payloadMode.header') },
                ]}
                onValueChange={(value) => patchHmac({ payloadMode: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.signatureHeader')}>
            {({ id }) => (
              <Input
                id={id}
                value={hmac.signatureHeader}
                mono
                onChange={(event) => patchHmac({ signatureHeader: event.target.value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.signaturePrefix')}>
            {({ id }) => (
              <Input
                id={id}
                value={hmac.signaturePrefix}
                placeholder={t('hub.sources.auth.signaturePrefixPlaceholder')}
                mono
                onChange={(event) => patchHmac({ signaturePrefix: event.target.value })}
              />
            )}
          </FormField>
          {hmac.payloadMode === 'header' ? (
            <FormField label={t('hub.sources.auth.payloadHeader')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={hmac.payloadHeaderName}
                  mono
                  onChange={(event) => patchHmac({ payloadHeaderName: event.target.value })}
                />
              )}
            </FormField>
          ) : null}
          {hmac.payloadMode === 'query' ? (
            <FormField label={t('hub.sources.auth.signatureQuery')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={hmac.signatureQueryParam}
                  mono
                  onChange={(event) => patchHmac({ signatureQueryParam: event.target.value })}
                />
              )}
            </FormField>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-border/70 pt-3 sm:grid-cols-2">
          {!isBodyTs ? (
            <div className="sm:col-span-2">
              <Switch
                id="source-hmac-require-timestamp"
                checked={hmac.requireTimestamp}
                onCheckedChange={(checked) => patchHmac({ requireTimestamp: checked })}
                label={t('hub.sources.auth.requireTimestamp')}
              />
            </div>
          ) : null}
          {showTimestamp ? (
            <>
              <FormField label={t('hub.sources.auth.timestampHeader')}>
                {({ id }) => (
                  <Input
                    id={id}
                    value={hmac.timestampHeader}
                    mono
                    onChange={(event) => patchHmac({ timestampHeader: event.target.value })}
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.auth.tolerance')} htmlFor="source-hmac-tolerance">
                {({ id }) => (
                  <Input
                    id={id}
                    value={hmac.timestampToleranceSeconds}
                    inputMode="numeric"
                    mono
                    onChange={(event) =>
                      patchHmac({ timestampToleranceSeconds: event.target.value })
                    }
                  />
                )}
              </FormField>
              {hmac.payloadMode === 'query' ? (
                <FormField label={t('hub.sources.auth.timestampQuery')}>
                  {({ id }) => (
                    <Input
                      id={id}
                      value={hmac.timestampQueryParam}
                      mono
                      onChange={(event) => patchHmac({ timestampQueryParam: event.target.value })}
                    />
                  )}
                </FormField>
              ) : null}
            </>
          ) : null}
          {isBodyTs ? (
            <>
              <FormField label={t('hub.sources.auth.timestampOrder')}>
                {({ id }) => (
                  <Select
                    id={id}
                    value={hmac.timestampOrder}
                    options={[
                      { value: 'body-first', label: t('hub.sources.auth.order.bodyFirst') },
                      { value: 'ts-first', label: t('hub.sources.auth.order.tsFirst') },
                    ]}
                    onValueChange={(value) => patchHmac({ timestampOrder: value })}
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.auth.separator')}>
                {({ id }) => (
                  <Input
                    id={id}
                    value={hmac.timestampSeparator}
                    placeholder={t('hub.sources.auth.separatorPlaceholder')}
                    mono
                    onChange={(event) => patchHmac({ timestampSeparator: event.target.value })}
                  />
                )}
              </FormField>
              <p className="rounded bg-surface px-2 py-1 font-mono text-[11px] text-fg-muted sm:col-span-2">
                {t('hub.sources.auth.concatPreview', { formula: concatFormula })}
              </p>
            </>
          ) : null}
        </div>
      </div>
    </details>
  );
}

/** Compact authentication subform: the common bearer token stays one field deep. */
export function AuthSection({ draft, isEdit, patch, patchHmac }: AuthSectionProps) {
  const { t } = useI18n();
  const authOptions: SelectOption<SourceAuth['type']>[] = [
    { value: 'bearer', label: t('hub.sources.auth.bearer') },
    { value: 'header_token', label: t('hub.sources.auth.headerToken') },
    { value: 'query_token', label: t('hub.sources.auth.queryToken') },
    { value: 'hmac', label: t('hub.sources.auth.hmac') },
    { value: 'none', label: t('hub.sources.auth.none') },
  ];

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-xs font-semibold text-fg">{t('hub.sources.auth.title')}</h3>
      <FormField
        label={t('hub.sources.auth.method')}
        hint={isEdit ? undefined : t('hub.sources.auth.defaultHint')}
      >
        {({ id }) => (
          <Select
            id={id}
            value={draft.authType}
            disabled={draft.adapterType === 'shoutrrr'}
            options={authOptions}
            onValueChange={(value) => patch({ authType: value })}
          />
        )}
      </FormField>

      {draft.authType === 'header_token' ? (
        <FormField label={t('hub.sources.auth.headerName')}>
          {({ id }) => (
            <Input
              id={id}
              value={draft.headerName}
              mono
              onChange={(event) => patch({ headerName: event.target.value })}
            />
          )}
        </FormField>
      ) : null}

      {draft.authType === 'query_token' ? (
        <FormField label={t('hub.sources.auth.queryParam')}>
          {({ id }) => (
            <Input
              id={id}
              value={draft.queryParam}
              mono
              onChange={(event) => patch({ queryParam: event.target.value })}
            />
          )}
        </FormField>
      ) : null}

      {draft.authType === 'hmac' ? (
        <HmacSettingsSection hmac={draft.hmac} patchHmac={patchHmac} />
      ) : null}

      {draft.authType !== 'none' ? (
        <FormField
          label={t('hub.sources.auth.secret')}
          htmlFor="source-secret"
          hint={isEdit ? t('hub.sources.auth.secretEditHint') : t('hub.sources.auth.secretHint')}
          required={!isEdit}
        >
          {({ id }) => (
            <div className="flex items-center gap-2">
              <SecretInput
                id={id}
                value={draft.secret}
                onChange={(event) => patch({ secret: event.target.value })}
                className="flex-1"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void api.sources.generateSecret().then((result) => {
                    patch({ secret: result.secret });
                  });
                }}
              >
                {t('hub.sources.auth.generate')}
              </Button>
            </div>
          )}
        </FormField>
      ) : (
        <Switch
          checked={draft.trustedInternal}
          onCheckedChange={(checked) => patch({ trustedInternal: checked })}
          label={t('hub.sources.trusted.label')}
          description={t('hub.sources.trusted.hint')}
        />
      )}
    </section>
  );
}
