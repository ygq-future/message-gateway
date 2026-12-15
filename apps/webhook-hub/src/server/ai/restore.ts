import type { PlaceholderVault } from '../redaction/placeholder-vault';
import type { FieldRedactionReport } from '../redaction/types';
import type { AiPatch } from './types';

export interface RestoredAiPatch {
  patch: AiPatch;
  /** Placeholder-like tokens the model corrupted or invented; the caller must degrade. */
  corrupted: string[];
}

/** Keep a single unambiguous code available to summary-only routes, even when the model omits it. */
export function includeVerificationCode(
  patch: AiPatch,
  reports: readonly FieldRedactionReport[],
): AiPatch {
  let code: string | undefined;
  for (const report of reports) {
    if (report.field !== 'title' && report.field !== 'content') continue;
    for (const span of report.spans) {
      if (span.type !== 'OTP') continue;
      if (code && code !== span.placeholder) return patch;
      code = span.placeholder;
    }
  }
  if (!code || patch.summary.includes(code)) return patch;
  return { ...patch, summary: patch.summary ? `${patch.summary}\n${code}` : code };
}

/**
 * Restores every placeholder-bearing AI field from the per-request vault.
 *
 * The vault lives only for this request, so the restored copy is the single point where real
 * values re-enter the pipeline; `rawPatch` stays placeholder-safe for audit rows.
 */
export function restoreAiPatch(vault: PlaceholderVault, raw: AiPatch): RestoredAiPatch {
  const title = vault.restore(raw.title);
  const summary = vault.restore(raw.summary);
  const reason = vault.restore(raw.reason);
  const keyPoints = raw.keyPoints.map((point) => vault.restore(point));
  const actions = raw.actions.map((action) => vault.restore(action));
  const tags = raw.tags.map((tag) => vault.restore(tag));

  const corrupted = [
    ...title.corrupted,
    ...summary.corrupted,
    ...reason.corrupted,
    ...keyPoints.flatMap((point) => point.corrupted),
    ...actions.flatMap((action) => action.corrupted),
    ...tags.flatMap((tag) => tag.corrupted),
  ];

  return {
    patch: {
      ...raw,
      title: title.text,
      summary: summary.text,
      reason: reason.text,
      keyPoints: keyPoints.map((point) => point.text),
      actions: actions.map((action) => action.text),
      tags: tags.map((tag) => tag.text),
    },
    corrupted,
  };
}
