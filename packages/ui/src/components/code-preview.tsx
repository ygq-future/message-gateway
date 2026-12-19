import { useState, type ReactNode } from 'react';
import { Check, Copy, WrapText } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { Button } from './forms';

export interface CodeBlockProps {
  code: string;
  label?: string;
  language?: string;
  copyable?: boolean;
  className?: string;
  /** Optional highlighted rendering of `code`; copying still uses the raw `code` string. */
  children?: ReactNode;
}

export function CodeBlock({
  code,
  label,
  language,
  copyable = true,
  className,
  children,
}: CodeBlockProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const isJson = language?.toLowerCase() === 'json';
  const [wrapLines, setWrapLines] = useState(false);
  const shouldWrap = !isJson || wrapLines;

  async function handleCopy() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className={cn(
        'max-w-full min-w-0 overflow-hidden rounded-lg border border-border bg-subtle/60',
        className,
      )}
    >
      {label || language || copyable || isJson ? (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-surface/80 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            {label ? <span className="truncate text-xs font-medium text-fg">{label}</span> : null}
            {language ? (
              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-fg-muted uppercase">
                {language}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {isJson ? (
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={wrapLines}
                onClick={() => setWrapLines((value) => !value)}
                leadingIcon={<WrapText className="size-3.5" aria-hidden="true" />}
                className="aria-pressed:bg-subtle aria-pressed:text-fg"
              >
                <span>{t('common.codeBlock.wrap')}</span>
              </Button>
            ) : null}
            {copyable ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void handleCopy();
                }}
                aria-label={copied ? t('common.action.copied') : t('common.action.copy')}
                leadingIcon={
                  copied ? (
                    <Check className="size-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )
                }
              >
                <span>{copied ? t('common.action.copied') : t('common.action.copy')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <pre
        className={cn(
          'max-w-full min-w-0 p-3 font-mono text-xs leading-relaxed text-fg tabular-nums',
          shouldWrap
            ? '[overflow-wrap:anywhere] whitespace-pre-wrap'
            : 'overflow-x-auto whitespace-pre',
        )}
      >
        <code>{children ?? code}</code>
      </pre>
    </div>
  );
}

export type DiffSegmentKind = 'plain' | 'redacted' | 'restored' | 'added' | 'removed';

export interface DiffSegment {
  text: string;
  kind: DiffSegmentKind;
  tag?: string;
}

export interface DiffHighlightProps {
  segments: ReadonlyArray<DiffSegment>;
  className?: string;
}

const DIFF_SEGMENT_STYLES: Record<DiffSegmentKind, string> = {
  plain: 'text-fg',
  redacted:
    'rounded border border-warning/35 bg-warning-soft px-1 py-0.5 text-warning font-semibold',
  restored:
    'rounded border border-success/35 bg-success-soft px-1 py-0.5 text-success font-semibold',
  added: 'rounded bg-success-soft px-0.5 text-success',
  removed: 'rounded bg-danger-soft px-0.5 text-danger line-through',
};

export function DiffHighlight({ segments, className }: DiffHighlightProps) {
  return (
    <div
      className={cn(
        'max-w-full min-w-0 rounded-lg border border-border bg-surface p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap tabular-nums',
        className,
      )}
    >
      {segments.map((seg, idx) => (
        <span key={idx} className={DIFF_SEGMENT_STYLES[seg.kind]}>
          {seg.text}
          {seg.tag ? (
            <span className="ml-1 rounded bg-surface/80 px-1 text-[10px] font-medium text-fg-muted">
              {seg.tag}
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}
