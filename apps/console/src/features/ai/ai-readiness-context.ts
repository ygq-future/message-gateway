import type { AiReadinessReason, AiReadinessState } from '@mg/shared/contracts';
import { createContext, useContext } from 'react';
import type { TranslateFn } from '@mg/ui';

export interface AiReadinessContextValue {
  status: 'loading' | 'loaded' | 'error';
  readiness: AiReadinessState | null;
  ready: boolean;
  canEnableMaster: boolean;
  reasonText: string;
  refresh: () => Promise<void>;
}

export const DEFAULT_READINESS: AiReadinessContextValue = {
  status: 'loading',
  readiness: null,
  ready: false,
  canEnableMaster: false,
  reasonText: '',
  refresh: () => Promise.resolve(),
};

export const AiReadinessContext = createContext<AiReadinessContextValue>(DEFAULT_READINESS);

export function useAiReadiness(): AiReadinessContextValue {
  return useContext(AiReadinessContext);
}

export function formatAiReadinessReason(
  reason: AiReadinessReason | null | undefined,
  t: TranslateFn,
): string {
  switch (reason) {
    case 'ready':
      return t('hub.ai.readiness.ready');
    case 'master_off':
      return t('hub.ai.readiness.master_off');
    case 'no_providers':
      return t('hub.ai.readiness.no_providers');
    case 'no_enabled_providers':
      return t('hub.ai.readiness.no_enabled_providers');
    case 'untested_providers':
      return t('hub.ai.readiness.untested_providers');
    case 'all_tests_failed':
      return t('hub.ai.readiness.all_tests_failed');
    default:
      return t('hub.ai.readiness.unknown');
  }
}
