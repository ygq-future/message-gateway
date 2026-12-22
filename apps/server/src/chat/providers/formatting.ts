import type { PushFormat } from '@mg/shared';

export type VerificationCodePlacement = 'standalone' | 'inline';

/**
 * Platform-specific formatter for highlighted snippets (such as verification codes) inside
 * outbound push messages. Each bot provider implements this contract so `routing/render.ts`
 * emits platform-agnostic canonical Markdown while every platform renders codes using its
 * native highlight or tap-to-copy syntax.
 */
export interface PushContentFormatter {
  /** Formats a verification code for the target platform, message format, and line placement. */
  formatVerificationCode(
    code: string,
    format: PushFormat,
    placement?: VerificationCodePlacement,
  ): string;
}

/** Canonical inline-code default: keeps backticks for Markdown channels and raw text otherwise. */
export const DEFAULT_PUSH_CONTENT_FORMATTER: PushContentFormatter = {
  formatVerificationCode(code, format) {
    return format === 'markdown' ? `\`${code}\`` : code;
  },
};

/** Reads the structured verification code from push dispatch metadata, if present. */
export function readVerificationCodeMetadata(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  const value = metadata?.verificationCode;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rewrites canonical inline-code tokens (`` `<code>` ``) matching `verificationCode` using the
 * provider's formatter. Standalone lines are passed with `placement: 'standalone'` so platforms
 * without inline code (such as QQ Official Bot) can render a callout block instead of breaking
 * inline prose.
 */
export function applyVerificationCodeFormat(
  content: string,
  metadata: Record<string, unknown> | undefined,
  format: PushFormat,
  formatter: PushContentFormatter = DEFAULT_PUSH_CONTENT_FORMATTER,
): string {
  const code = readVerificationCodeMetadata(metadata);
  if (!code || !content.includes(`\`${code}\``)) return content;

  const token = `\`${code}\``;
  const standaloneText = formatter.formatVerificationCode(code, format, 'standalone');
  const inlineText = formatter.formatVerificationCode(code, format, 'inline');
  if (standaloneText === token && inlineText === token) return content;

  const inlinePattern = new RegExp(`(?<!\`)${escapeRegExp(token)}(?!\`)`, 'g');
  return content
    .split('\n')
    .map((line) => {
      if (line.trim() === token) {
        return line.replace(token, standaloneText);
      }
      return line.replace(inlinePattern, () => inlineText);
    })
    .join('\n');
}
