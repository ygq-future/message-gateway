import type { PushErrorDiagnostic } from '@mg/shared/contracts';
import { Badge, useI18n } from '@mg/ui';
import { AlertTriangle } from 'lucide-react';

export interface DiagnosticBannerProps {
  diagnostic: PushErrorDiagnostic;
  className?: string;
}

export function DiagnosticBanner({ diagnostic, className }: DiagnosticBannerProps) {
  const { locale, t } = useI18n();
  const title = locale === 'zh-CN' ? diagnostic.titleZh : diagnostic.titleEn;
  const hint = locale === 'zh-CN' ? diagnostic.hintZh : diagnostic.hintEn;

  return (
    <div
      role="alert"
      className={`flex flex-col gap-2.5 rounded-lg border border-danger/30 bg-danger-soft p-3.5 text-fg ${className ?? ''}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
          <span className="text-sm font-semibold text-danger">{title}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="danger" mono>
            {diagnostic.code}
          </Badge>
          {diagnostic.httpStatus !== undefined ? (
            <Badge tone="neutral" mono>
              {t('gateway.diagnostic.http', { status: diagnostic.httpStatus })}
            </Badge>
          ) : null}
          {diagnostic.retryable ? (
            <Badge tone="warning">{t('gateway.diagnostic.retryable')}</Badge>
          ) : null}
        </div>
      </div>

      <p className="text-xs leading-relaxed text-fg">{hint}</p>

      <div className="rounded border border-border bg-surface/80 px-2.5 py-1.5 font-mono text-[11px] break-all text-fg-muted">
        <span className="mr-1.5 font-sans font-medium text-fg-subtle">
          {t('gateway.diagnostic.rawError')}:
        </span>
        {diagnostic.rawMessage}
      </div>
    </div>
  );
}
