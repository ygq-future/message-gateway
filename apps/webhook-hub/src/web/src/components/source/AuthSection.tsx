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
import { hubApi, type SourceAuth } from '../../api';
import type { HmacDraft, SourceDraft } from './model';

export interface AuthSectionProps {
  draft: SourceDraft;
  isEdit: boolean;
  patch: (next: Partial<SourceDraft>) => void;
  patchHmac: (next: Partial<HmacDraft>) => void;
}

export function AuthSection({ draft, isEdit, patch, patchHmac }: AuthSectionProps) {
  const { t } = useI18n();
  const authOptions: SelectOption<SourceAuth['type']>[] = [
    { value: 'none', label: t('hub.sources.auth.none') },
    { value: 'bearer', label: t('hub.sources.auth.bearer') },
    { value: 'header_token', label: t('hub.sources.auth.headerToken') },
    { value: 'query_token', label: t('hub.sources.auth.queryToken') },
    { value: 'hmac', label: t('hub.sources.auth.hmac') },
  ];

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
      <h3 className="text-sm font-semibold text-fg">{t('hub.sources.auth.title')}</h3>
      <FormField label={t('hub.sources.field.adapter')}>
        {({ id }) => (
          <Select
            id={id}
            value={draft.authType}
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
              onChange={(event) => patch({ headerName: event.target.value })}
              className="font-mono"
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
              onChange={(event) => patch({ queryParam: event.target.value })}
              className="font-mono"
            />
          )}
        </FormField>
      ) : null}

      {draft.authType === 'hmac' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('hub.sources.auth.algorithm')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.hmac.algorithm}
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
                value={draft.hmac.encoding}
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
                value={draft.hmac.payloadMode}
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
                value={draft.hmac.signatureHeader}
                onChange={(event) => patchHmac({ signatureHeader: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.timestampHeader')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.hmac.timestampHeader}
                onChange={(event) => patchHmac({ timestampHeader: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.tolerance')} htmlFor="source-hmac-tolerance">
            {({ id }) => (
              <Input
                id={id}
                value={draft.hmac.timestampToleranceSeconds}
                inputMode="numeric"
                onChange={(event) => patchHmac({ timestampToleranceSeconds: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.timestampUnit')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.hmac.timestampUnit}
                options={[
                  { value: 'auto', label: t('hub.sources.auth.unit.auto') },
                  { value: 's', label: t('hub.sources.auth.unit.s') },
                  { value: 'ms', label: t('hub.sources.auth.unit.ms') },
                  { value: 'iso', label: t('hub.sources.auth.unit.iso') },
                ]}
                onValueChange={(value) => patchHmac({ timestampUnit: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.auth.timestampOrder')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.hmac.timestampOrder}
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
                value={draft.hmac.timestampSeparator}
                onChange={(event) => patchHmac({ timestampSeparator: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          {draft.hmac.payloadMode === 'header' ? (
            <FormField label={t('hub.sources.auth.payloadHeader')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.hmac.payloadHeaderName}
                  onChange={(event) => patchHmac({ payloadHeaderName: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
          ) : null}
          {draft.hmac.payloadMode === 'query' ? (
            <>
              <FormField label={t('hub.sources.auth.signatureQuery')}>
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.hmac.signatureQueryParam}
                    onChange={(event) => patchHmac({ signatureQueryParam: event.target.value })}
                    className="font-mono"
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.auth.timestampQuery')}>
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.hmac.timestampQueryParam}
                    onChange={(event) => patchHmac({ timestampQueryParam: event.target.value })}
                    className="font-mono"
                  />
                )}
              </FormField>
            </>
          ) : null}
          <FormField label={t('hub.sources.auth.signaturePrefix')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.hmac.signaturePrefix}
                onChange={(event) => patchHmac({ signaturePrefix: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
        </div>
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
                variant="outline"
                onClick={() => {
                  void hubApi.generateSecret().then((result) => {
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
