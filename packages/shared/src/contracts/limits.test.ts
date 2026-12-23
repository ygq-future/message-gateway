import { describe, expect, it } from 'bun:test';
import { DEFAULT_WEBHOOK_MAX_BODY_BYTES } from '../defaults';
import { DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES } from '../http';
import {
  AUDIT_LIMITS,
  AUDIT_TEXT_MAX_CHARS,
  DRY_RUN_RAW_BODY_MAX_CHARS,
  GUARD_TEST_LIMIT,
  INGRESS_LIMITS,
  parseBoundedByteEnv,
  RAW_PAYLOAD_BODY_CAP_BYTES,
  REDACTION_LIMITS,
  resolveGuardWasmThreads,
  resolveImapMaxMessageBytes,
  resolveWebhookMaxBodyBytes,
} from './index';

describe('centralized pipeline limits and env resolvers', () => {
  it('keeps legacy exported limit constants bound to the SSOT groups', () => {
    expect(DEFAULT_WEBHOOK_MAX_BODY_BYTES).toBe(INGRESS_LIMITS.webhookMaxBodyBytesDefault);
    expect(DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES).toBe(INGRESS_LIMITS.outboundMaxResponseBytes);
    expect(RAW_PAYLOAD_BODY_CAP_BYTES).toBe(AUDIT_LIMITS.rawPayloadBodyCapBytes);
    expect(AUDIT_TEXT_MAX_CHARS).toBe(AUDIT_LIMITS.textMaxChars);
    expect(DRY_RUN_RAW_BODY_MAX_CHARS).toBe(AUDIT_LIMITS.dryRunRawBodyMaxChars);
    expect(GUARD_TEST_LIMIT).toBe(REDACTION_LIMITS.guardTestMaxChars);
  });

  it('parses valid integer byte limits and clamps them within safe bounds', () => {
    expect(parseBoundedByteEnv(undefined, 1000, 100, 5000)).toBe(1000);
    expect(parseBoundedByteEnv('2048', 1000, 100, 5000)).toBe(2048);
    expect(parseBoundedByteEnv('  3000  ', 1000, 100, 5000)).toBe(3000);
    expect(parseBoundedByteEnv('10', 1000, 100, 5000)).toBe(100);
    expect(parseBoundedByteEnv('999999', 1000, 100, 5000)).toBe(5000);
  });

  it('falls back to the default on malformed, negative, or non-integer env values', () => {
    for (const bad of ['', '   ', '-500', '12.5', '10MB', 'abc', '9999999999999999999999']) {
      expect(parseBoundedByteEnv(bad, 1000, 100, 5000)).toBe(1000);
    }
  });

  it('resolves MG_WEBHOOK_MAX_BODY_BYTES and MG_IMAP_MAX_MESSAGE_BYTES with clamping', () => {
    expect(resolveWebhookMaxBodyBytes({})).toBe(INGRESS_LIMITS.webhookMaxBodyBytesDefault);
    expect(resolveWebhookMaxBodyBytes({ MG_WEBHOOK_MAX_BODY_BYTES: '4194304' })).toBe(4_194_304);
    expect(resolveWebhookMaxBodyBytes({ MG_WEBHOOK_MAX_BODY_BYTES: '1' })).toBe(
      INGRESS_LIMITS.webhookMaxBodyBytesMin,
    );
    expect(resolveWebhookMaxBodyBytes({ MG_WEBHOOK_MAX_BODY_BYTES: '999999999' })).toBe(
      INGRESS_LIMITS.webhookMaxBodyBytesMax,
    );

    expect(resolveImapMaxMessageBytes({})).toBe(INGRESS_LIMITS.imapMaxMessageBytesDefault);
    expect(resolveImapMaxMessageBytes({ MG_IMAP_MAX_MESSAGE_BYTES: '26214400' })).toBe(26_214_400);
    expect(resolveImapMaxMessageBytes({ MG_IMAP_MAX_MESSAGE_BYTES: '0' })).toBe(
      INGRESS_LIMITS.imapMaxMessageBytesMin,
    );
    expect(resolveImapMaxMessageBytes({ MG_IMAP_MAX_MESSAGE_BYTES: '999999999999' })).toBe(
      INGRESS_LIMITS.imapMaxMessageBytesMax,
    );
  });

  it('resolves MG_GUARD_WASM_THREADS from host CPU count and clamps explicit overrides', () => {
    expect(resolveGuardWasmThreads({}, 1)).toBe(1);
    expect(resolveGuardWasmThreads({}, 2)).toBe(1);
    expect(resolveGuardWasmThreads({}, 4)).toBe(2);
    expect(resolveGuardWasmThreads({}, 8)).toBe(4);
    expect(resolveGuardWasmThreads({}, 32)).toBe(REDACTION_LIMITS.guardWasmThreadsDefaultCap);
    expect(resolveGuardWasmThreads({}, 0)).toBe(1);

    expect(resolveGuardWasmThreads({ MG_GUARD_WASM_THREADS: '1' }, 16)).toBe(1);
    expect(resolveGuardWasmThreads({ MG_GUARD_WASM_THREADS: '8' }, 16)).toBe(8);
    expect(resolveGuardWasmThreads({ MG_GUARD_WASM_THREADS: '0' }, 16)).toBe(
      REDACTION_LIMITS.guardWasmThreadsMin,
    );
    expect(resolveGuardWasmThreads({ MG_GUARD_WASM_THREADS: '64' }, 16)).toBe(
      REDACTION_LIMITS.guardWasmThreadsMax,
    );
    expect(resolveGuardWasmThreads({ MG_GUARD_WASM_THREADS: 'fast' }, 8)).toBe(4);
  });
});
