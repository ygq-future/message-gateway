import { z } from 'zod';
import { MAIL_ACCOUNT_DEFAULTS } from '@mg/shared/defaults';

export const mailProviderPresetSchema = z.enum([
  'qq',
  'mail_163',
  'gmail',
  'icloud',
  'outlook',
  'custom',
]);

export type MailProviderPreset = z.infer<typeof mailProviderPresetSchema>;

export interface MailProviderPresetDefinition {
  id: MailProviderPreset;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  /** Short setup hint shown by the admin UI next to the preset picker. */
  hint: string;
}

export const MAIL_PROVIDER_PRESETS: readonly MailProviderPresetDefinition[] = [
  {
    id: 'qq',
    label: 'QQ Mail',
    host: 'imap.qq.com',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Use an authorization code generated in QQ Mail settings as the password.',
  },
  {
    id: 'mail_163',
    label: 'NetEase 163 Mail',
    host: 'imap.163.com',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Enable IMAP in 163 Mail and use the client authorization code.',
  },
  {
    id: 'gmail',
    label: 'Gmail (App Password)',
    host: 'imap.gmail.com',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Requires 2-Step Verification and a 16-character Google App Password.',
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Use an app-specific password generated from your Apple Account.',
  },
  {
    id: 'outlook',
    label: 'Outlook / Microsoft 365',
    host: 'outlook.office365.com',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Password authentication depends on the tenant policy; OAuth2 is reserved for Phase 2.',
  },
  {
    id: 'custom',
    label: 'Custom IMAP (SSL/TLS)',
    host: '',
    port: MAIL_ACCOUNT_DEFAULTS.imapPort,
    secure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    hint: 'Point at any IMAP server that accepts LOGIN with a password.',
  },
];
