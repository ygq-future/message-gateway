import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, sectionPath, useI18n } from '@mg/ui';
import { withConsoleBasePath } from '../../shared/base-path';
import {
  AiReadinessContext,
  formatAiReadinessReason,
  useAiReadiness,
} from './ai-readiness-context';
import { hubApi, type AiReadinessState } from '../../api';

export function AiReadinessProvider({
  children,
  authenticated = true,
  initialReadiness = null,
}: {
  children: ReactNode;
  authenticated?: boolean;
  initialReadiness?: AiReadinessState | null;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    initialReadiness ? 'loaded' : 'loading',
  );
  const [readiness, setReadiness] = useState<AiReadinessState | null>(initialReadiness);

  const request = useRef(0);
  const refresh = useCallback(async () => {
    if (!authenticated) return;
    const id = ++request.current;
    setStatus((prev) => (prev === 'loaded' ? 'loaded' : 'loading'));
    try {
      const res = await hubApi.getAiReadiness();
      if (id !== request.current) return;
      setReadiness(res.readiness);
      setStatus('loaded');
    } catch {
      if (id !== request.current) return;
      setReadiness(null);
      setStatus('error');
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated || initialReadiness) return;
    let active = true;
    const id = ++request.current;
    void hubApi
      .getAiReadiness()
      .then((res) => {
        if (!active || id !== request.current) return;
        setReadiness(res.readiness);
        setStatus('loaded');
      })
      .catch(() => {
        if (!active || id !== request.current) return;
        setReadiness(null);
        setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [authenticated, initialReadiness]);

  const ready = status === 'loaded' && readiness?.ready === true;
  const canEnableMaster = status === 'loaded' && readiness?.canEnableMaster === true;
  const reasonText =
    status === 'loaded' && readiness
      ? formatAiReadinessReason(readiness.reason, t)
      : t('hub.ai.readiness.unknown');

  return (
    <AiReadinessContext.Provider
      value={{ status, readiness, ready, canEnableMaster, reasonText, refresh }}
    >
      {children}
    </AiReadinessContext.Provider>
  );
}

export function AiDisabledNotice({
  compact = false,
  hint,
  onNavigateAi,
  className = '',
}: {
  compact?: boolean;
  hint?: string;
  onNavigateAi?: () => void;
  className?: string;
}) {
  const { t } = useI18n();
  const { status, reasonText, refresh } = useAiReadiness();

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning-soft/50 px-3 py-2 text-xs text-fg ${className}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{reasonText}</span>
        {!compact && hint ? <span className="text-[11px] text-fg-muted">{hint}</span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {status === 'error' ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void refresh();
            }}
          >
            {t('hub.ai.readiness.retry')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (onNavigateAi) {
              onNavigateAi();
            } else {
              window.open(withConsoleBasePath(sectionPath('ai')), '_blank', 'noopener,noreferrer');
            }
          }}
        >
          {t('hub.ai.readiness.gotoAi')}
        </Button>
      </div>
    </div>
  );
}
