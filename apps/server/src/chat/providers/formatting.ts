import type { PushFormat } from '@mg/shared';
import {
  composeProviderMessage,
  flattenMarkdownLinks,
  type PushContentFormatter,
  type PushMessagePayload,
} from './types';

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

export interface PreparedProviderMessage {
  plainText: string;
  markdownBody: string;
  markdownPlainFallback: string;
}

/** Applies provider verification-code formatting and composes plain, Markdown, and fallback bodies. */
export function prepareProviderMessage(
  message: Pick<PushMessagePayload, 'title' | 'content' | 'metadata'>,
  formatter: PushContentFormatter = DEFAULT_PUSH_CONTENT_FORMATTER,
): PreparedProviderMessage {
  const formattedPlainContent = applyVerificationCodeFormat(
    message.content,
    message.metadata,
    'text',
    formatter,
  );
  const formattedMarkdownContent = applyVerificationCodeFormat(
    message.content,
    message.metadata,
    'markdown',
    formatter,
  );
  return {
    plainText: composeProviderMessage(message.title, formattedPlainContent, 'text'),
    markdownBody: composeProviderMessage(message.title, formattedMarkdownContent, 'markdown'),
    markdownPlainFallback: composeProviderMessage(
      message.title,
      flattenMarkdownLinks(formattedPlainContent),
      'text',
    ),
  };
}
