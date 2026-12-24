import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackupProxyTestResponse } from '@mg/shared/contracts';
import { api } from '../api';
import { errorMessage } from './error-message';

export interface UseProxyProbeOptions {
  probeFn?: (proxyUrl: string) => Promise<BackupProxyTestResponse>;
}

/** Single-flight proxy connectivity probe bound to the tested URL. */
export function useProxyProbe({ probeFn }: UseProxyProbeOptions = {}) {
  const [testing, setTesting] = useState(false);
  const [state, setState] = useState<{ testedUrl: string; result: BackupProxyTestResponse } | null>(
    null,
  );
  const defaultProbe = (url: string) => api.network.testProxy(url);
  const refs = useRef({ probeFn: probeFn ?? defaultProbe, inFlight: false, mounted: true, seq: 0 });

  useEffect(() => {
    refs.current.probeFn = probeFn ?? defaultProbe;
  });
  useEffect(() => {
    const r = refs.current;
    r.mounted = true;
    return () => {
      r.mounted = false;
      r.seq += 1;
    };
  }, []);

  const probe = useCallback(async (rawUrl: string): Promise<BackupProxyTestResponse | null> => {
    const r = refs.current;
    const trimmed = rawUrl.trim();
    if (!trimmed || r.inFlight) return null;
    r.inFlight = true;
    const seq = ++r.seq;
    if (r.mounted) setTesting(true);
    try {
      const result = await r.probeFn(trimmed);
      if (r.mounted && seq === r.seq) setState({ testedUrl: trimmed, result });
      return result;
    } catch (err) {
      const result: BackupProxyTestResponse = {
        ok: false,
        proxyUrl: trimmed,
        reachable: false,
        latencyMs: 0,
        error: errorMessage(err),
      };
      if (r.mounted && seq === r.seq) setState({ testedUrl: trimmed, result });
      return result;
    } finally {
      r.inFlight = false;
      if (r.mounted && seq === r.seq) setTesting(false);
    }
  }, []);

  const reset = useCallback(() => {
    refs.current.seq += 1;
    refs.current.inFlight = false;
    setTesting(false);
    setState(null);
  }, []);

  const resultFor = useCallback(
    (rawUrl: string) => (state && state.testedUrl === rawUrl.trim() ? state.result : null),
    [state],
  );

  return { testing, result: state?.result ?? null, resultFor, probe, reset };
}
