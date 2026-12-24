import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { errorMessage } from './error-message';

export interface UseAsyncResourceOptions<T> {
  enabled?: boolean;
  key?: string | number | boolean | null;
  onSuccess?: (value: T) => void;
  onError?: (error: unknown) => string;
}

/** Race-safe async loader with token-derived loading/error state and stale-response cancellation. */
export function useAsyncResource<T>(
  loader: () => Promise<T>,
  { enabled = true, key, onSuccess, onError }: UseAsyncResourceOptions<T> = {},
) {
  const token = `${enabled ? 1 : 0}:${String(key ?? '')}`;
  const [data, setData] = useState<T | undefined>(undefined);
  const [settled, setSettled] = useState<{ token: string; error: string | null } | null>(null);
  const [reloading, setReloading] = useState<string | null>(null);

  const refs = useRef({ loader, onSuccess, onError, enabled, token, mounted: true, req: 0 });
  useEffect(() => {
    Object.assign(refs.current, { loader, onSuccess, onError, enabled, token });
  });
  useEffect(() => {
    const r = refs.current;
    r.mounted = true;
    return () => {
      r.mounted = false;
      r.req += 1;
    };
  }, []);

  const run = useCallback(async (silent: boolean, manual: boolean, activeToken: string) => {
    const r = refs.current;
    const req = ++r.req;
    if (!silent && manual && r.mounted) {
      setReloading(activeToken);
      setSettled({ token: activeToken, error: null });
    }
    try {
      const value = await r.loader();
      if (r.mounted && req === r.req) {
        setData(value);
        setSettled({ token: activeToken, error: null });
        r.onSuccess?.(value);
        return value;
      }
      return undefined;
    } catch (err) {
      if (r.mounted && req === r.req) {
        setSettled({ token: activeToken, error: r.onError ? r.onError(err) : errorMessage(err) });
      }
      return undefined;
    } finally {
      if (r.mounted && req === r.req) {
        setReloading((prev) => (prev === activeToken ? null : prev));
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      refs.current.req += 1;
      return;
    }
    void run(false, false, token);
    const r = refs.current;
    return () => {
      r.req += 1;
    };
  }, [enabled, token, run]);

  const reload = useCallback(
    (opts?: { silent?: boolean }) =>
      refs.current.enabled
        ? run(opts?.silent ?? false, true, refs.current.token)
        : Promise.resolve(undefined),
    [run],
  );

  const setError: Dispatch<SetStateAction<string | null>> = useCallback((next) => {
    setSettled((prev) => {
      const t = refs.current.token;
      const cur = prev?.token === t ? prev.error : null;
      return { token: t, error: typeof next === 'function' ? next(cur) : next };
    });
  }, []);

  const ok = settled?.token === token;
  return {
    data,
    setData,
    loading: enabled && (!ok || reloading === token),
    error: enabled && ok ? settled.error : null,
    setError,
    reload,
  };
}
