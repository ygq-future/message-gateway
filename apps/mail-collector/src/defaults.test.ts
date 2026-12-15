import { describe, expect, it } from 'bun:test';
import { createMailAccountSchema } from './server/accounts';
import { mailAccounts } from './server/db/schema';
import { MAIL_PROVIDER_PRESETS } from './server/presets';
import { emptyAccountForm, validateAccountForm } from './web/src/presentation';
import { MAIL_ACCOUNT_DEFAULTS, MAIL_ACCOUNT_LIMITS } from './defaults';

describe('mail-collector defaults', () => {
  it('applies the account defaults when the API payload omits them', () => {
    const parsed = createMailAccountSchema.parse({
      emailAddress: 'operator@example.com',
      imapHost: 'imap.example.com',
      password: 'secret',
    });
    expect(parsed.providerPreset).toBe(MAIL_ACCOUNT_DEFAULTS.providerPreset);
    expect(parsed.imapPort).toBe(MAIL_ACCOUNT_DEFAULTS.imapPort);
    expect(parsed.imapSecure).toBe(MAIL_ACCOUNT_DEFAULTS.imapSecure);
    expect(parsed.folders).toEqual([...MAIL_ACCOUNT_DEFAULTS.folders]);
    expect(parsed.pollIntervalSeconds).toBe(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds);
    expect(parsed.firstSyncPolicy).toBe(MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy);
    expect(parsed.latestN).toBe(MAIL_ACCOUNT_DEFAULTS.latestN);
    expect(parsed.bodyMaxChars).toBe(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars);
    expect(parsed.enabled).toBe(MAIL_ACCOUNT_DEFAULTS.enabled);
    expect(parsed.authType).toBe(MAIL_ACCOUNT_DEFAULTS.authType);
    expect(parsed.proxyMode).toBe(MAIL_ACCOUNT_DEFAULTS.proxyMode);
  });

  it('keeps the Drizzle column defaults in step with the account defaults', () => {
    const columns = mailAccounts as unknown as Record<
      string,
      { default: unknown; defaultFn?: unknown }
    >;
    const columnDefault = (name: string): unknown =>
      typeof columns[name]?.defaultFn === 'function'
        ? (columns[name].defaultFn as () => unknown)()
        : columns[name]?.default;

    expect({
      providerPreset: columnDefault('providerPreset'),
      imapPort: columnDefault('imapPort'),
      imapSecure: columnDefault('imapSecure'),
      authType: columnDefault('authType'),
      foldersJson: columnDefault('foldersJson'),
      pollIntervalSeconds: columnDefault('pollIntervalSeconds'),
      firstSyncPolicy: columnDefault('firstSyncPolicy'),
      latestN: columnDefault('latestN'),
      bodyMaxChars: columnDefault('bodyMaxChars'),
      enabled: columnDefault('enabled'),
      proxyMode: columnDefault('proxyMode'),
    }).toEqual({
      providerPreset: MAIL_ACCOUNT_DEFAULTS.providerPreset,
      imapPort: MAIL_ACCOUNT_DEFAULTS.imapPort,
      imapSecure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
      authType: MAIL_ACCOUNT_DEFAULTS.authType,
      foldersJson: JSON.stringify(MAIL_ACCOUNT_DEFAULTS.folders),
      pollIntervalSeconds: MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds,
      firstSyncPolicy: MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy,
      latestN: MAIL_ACCOUNT_DEFAULTS.latestN,
      bodyMaxChars: MAIL_ACCOUNT_DEFAULTS.bodyMaxChars,
      enabled: MAIL_ACCOUNT_DEFAULTS.enabled,
      proxyMode: MAIL_ACCOUNT_DEFAULTS.proxyMode,
    });
  });

  it('prefills the new-account form with values the form validation accepts', () => {
    const form = emptyAccountForm();
    expect(form.providerPreset).toBe(MAIL_ACCOUNT_DEFAULTS.providerPreset);
    expect(form.imapPort).toBe(String(MAIL_ACCOUNT_DEFAULTS.imapPort));
    expect(form.imapSecure).toBe(MAIL_ACCOUNT_DEFAULTS.imapSecure);
    expect(form.proxyMode).toBe(MAIL_ACCOUNT_DEFAULTS.proxyMode);
    expect(form.folders).toEqual([...MAIL_ACCOUNT_DEFAULTS.folders]);
    expect(form.pollIntervalSeconds).toBe(String(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds));
    expect(form.firstSyncPolicy).toBe(MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy);
    expect(form.latestN).toBe(String(MAIL_ACCOUNT_DEFAULTS.latestN));
    expect(form.bodyMaxChars).toBe(String(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars));
    expect(form.enabled).toBe(MAIL_ACCOUNT_DEFAULTS.enabled);

    expect(
      validateAccountForm(
        {
          ...form,
          emailAddress: 'operator@example.com',
          imapHost: 'imap.example.com',
          password: 'secret',
        },
        { requirePassword: true },
      ),
    ).toBeNull();
  });

  it('rejects account values just outside the shared limits', () => {
    const base = {
      emailAddress: 'operator@example.com',
      password: 'secret',
      imapHost: 'imap.example.com',
    };
    const outside = [
      { pollIntervalSeconds: MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMin - 1 },
      { latestN: MAIL_ACCOUNT_LIMITS.latestNMax + 1 },
      { bodyMaxChars: MAIL_ACCOUNT_LIMITS.bodyMaxCharsMin - 1 },
      { imapPort: MAIL_ACCOUNT_LIMITS.imapPortMax + 1 },
    ];
    for (const patch of outside) {
      expect(createMailAccountSchema.safeParse({ ...base, ...patch }).success).toBe(false);
    }
  });

  it('ships every provider preset on the default IMAP port and transport security', () => {
    for (const preset of MAIL_PROVIDER_PRESETS) {
      expect(preset.port).toBe(MAIL_ACCOUNT_DEFAULTS.imapPort);
      expect(preset.secure).toBe(MAIL_ACCOUNT_DEFAULTS.imapSecure);
    }
  });
});
