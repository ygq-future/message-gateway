import { readJsonBody, formatZodIssues } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import { GUARD_TEST_LIMIT } from '@mg/shared/contracts';
import {
  guardProbeRequestSchema,
  guardSettingsSchema,
  type GuardStatus,
} from '@mg/shared/contracts';
import type { WebhookHubRuntime } from '../runtime';
import { getGuardSettings, setGuardSettings } from '../settings';

const guardTestBodySchema = z.strictObject({
  text: z.string().min(1).max(GUARD_TEST_LIMIT),
});

const INSTALL_REQUIRED_ERROR = 'AstrLink Guard model is not installed';
const DISABLED_ERROR = 'AstrLink Guard detection is disabled';
const VERIFICATION_ERROR = 'AstrLink Guard model failed verification';
const COOLDOWN_ERROR = 'AstrLink Guard is cooling down after a failure';
const DOWNLOAD_FAILED_ERROR = 'AstrLink Guard model download failed';
const INSTALLATION_FAILED_ERROR = 'AstrLink Guard installation failed';
const RETRY_FAILED_ERROR = 'AstrLink Guard retry failed';
const TEST_FAILED_ERROR = 'AstrLink Guard local test failed';
const TEST_INVALID_ERROR = 'Invalid AstrLink Guard test request';

/** Structural match keeps the route independent of the manager's concrete error class. */
function guardUnavailableMessage(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== 'GuardUnavailableError') return null;
  const code = (error as Error & { code?: unknown }).code;
  if (code === 'missing') return INSTALL_REQUIRED_ERROR;
  if (code === 'verification') return VERIFICATION_ERROR;
  if (code === 'cooldown') return COOLDOWN_ERROR;
  if (code === 'disabled') return DISABLED_ERROR;
  return null;
}

function guardSettingsEqual(
  left: ReturnType<typeof getGuardSettings>,
  right: ReturnType<typeof getGuardSettings>,
): boolean {
  const leftSkip = left.skipLabels ?? [];
  const rightSkip = right.skipLabels ?? [];
  return (
    left.enabled === right.enabled &&
    left.threshold === right.threshold &&
    left.idleMs === right.idleMs &&
    (left.remoteUrl ?? undefined) === (right.remoteUrl ?? undefined) &&
    leftSkip.length === rightSkip.length &&
    leftSkip.every((label, index) => label === rightSkip[index])
  );
}

function statusPayload(status: GuardStatus): GuardStatus & { ok: true } {
  return { ok: true, ...status };
}

/**
 * AstrLink Guard lifecycle API. Every status response carries the full `GuardStatus` so the UI can
 * render enable/threshold/idle controls, download progress, local testing and deletion from one
 * shape. Installation details stay in their own endpoint because they never change per request.
 */
export function registerAdminGuardRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/guard', (c) => {
    return c.json(statusPayload(runtime.guard.status()));
  });

  app.get('/api/guard/installation', (c) => {
    return c.json({ ok: true, ...runtime.guard.installation() });
  });

  app.put('/api/guard', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = guardSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid AstrLink Guard settings',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    // Enabling requires either verified local weights or a custom external Guard URL.
    if (parsed.data.enabled && !runtime.guard.status().installed && !parsed.data.remoteUrl) {
      return c.json(
        { ...statusPayload(runtime.guard.status()), ok: false, error: INSTALL_REQUIRED_ERROR },
        409,
      );
    }

    const currentSettings = getGuardSettings(runtime.db);
    if (guardSettingsEqual(currentSettings, parsed.data)) {
      return c.json(statusPayload(runtime.guard.status()));
    }

    setGuardSettings(runtime.db, parsed.data, runtime.now());
    // Enabling starts the model load in the background; the response reports 'loading' instead of
    // blocking the admin request on the 39 MB read and ONNX session creation.
    runtime.guard.configure(parsed.data);
    return c.json(statusPayload(runtime.guard.status()));
  });

  app.post('/api/guard/download', async (c) => {
    try {
      await runtime.guard.download();
    } catch {
      // Automatic fetch progress and failures stay in status(); never echo remote URLs or paths.
      runtime.logger.warn('redaction', 'AstrLink Guard model download failed', {
        code: 'guard_download_failed',
      });
      return c.json({ ok: false, error: DOWNLOAD_FAILED_ERROR }, 502);
    }
    return c.json(statusPayload(runtime.guard.status()));
  });

  app.post('/api/guard/install', async (c) => {
    try {
      // Manual detection only: verifies operator-placed files; the network fetch is /download.
      await runtime.guard.install();
    } catch {
      runtime.logger.warn('redaction', 'AstrLink Guard installation failed', {
        code: 'guard_install_failed',
      });
      return c.json({ ok: false, error: INSTALLATION_FAILED_ERROR }, 502);
    }
    return c.json(statusPayload(runtime.guard.status()));
  });

  app.post('/api/guard/probe', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = guardProbeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid external AstrLink Guard URL',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const result = await runtime.guard.probeRemote(parsed.data.remoteUrl);
    return c.json({ ok: true, ...result });
  });

  app.post('/api/guard/retry', async (c) => {
    try {
      await runtime.guard.retry();
    } catch {
      runtime.logger.warn('redaction', 'AstrLink Guard retry failed', {
        code: 'guard_retry_failed',
      });
      return c.json({ ok: false, error: RETRY_FAILED_ERROR }, 502);
    }
    return c.json(statusPayload(runtime.guard.status()));
  });

  app.post('/api/guard/test', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = guardTestBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: TEST_INVALID_ERROR,
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const status = runtime.guard.status();
    if (!status.installed && !status.settings.remoteUrl) {
      return c.json({ ok: false, error: INSTALL_REQUIRED_ERROR }, 409);
    }
    if (!status.settings.enabled) {
      return c.json({ ok: false, error: DISABLED_ERROR }, 409);
    }

    try {
      // The manager runs the real local detector and masks through the per-request vault; the
      // route never forwards the input to an AI provider and never logs the text.
      const result = await runtime.guard.test(parsed.data.text);
      return c.json({ ok: true, text: result.text, spans: result.spans });
    } catch (err) {
      const unavailable = guardUnavailableMessage(err);
      if (unavailable) {
        return c.json({ ok: false, error: unavailable }, 409);
      }
      if (err instanceof RangeError) {
        return c.json({ ok: false, error: TEST_INVALID_ERROR }, 400);
      }
      runtime.logger.warn('redaction', 'AstrLink Guard local test failed', {
        code: 'guard_test_failed',
      });
      return c.json({ ok: false, error: TEST_FAILED_ERROR }, 502);
    }
  });

  app.delete('/api/guard', async (c) => {
    let deleteFailed = false;
    try {
      await runtime.guard.delete();
    } catch {
      deleteFailed = true;
    }
    // Deleting local weights disables the detector unless an external Guard URL is configured.
    const stored = getGuardSettings(runtime.db);
    const updated = setGuardSettings(
      runtime.db,
      stored.remoteUrl ? stored : { ...stored, enabled: false },
      runtime.now(),
    );
    runtime.guard.configure(updated);
    if (deleteFailed) {
      // The manager normally reports partial removal through GuardStatus.error='delete'; a hard
      // rejection is still answered without surfacing paths, permissions or raw error text.
      runtime.logger.warn('redaction', 'AstrLink Guard model deletion failed', {
        code: 'guard_delete_failed',
      });
      return c.json({ ok: false, error: 'AstrLink Guard model deletion failed' }, 502);
    }
    return c.json(statusPayload(runtime.guard.status()));
  });
}
