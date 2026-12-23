import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './error-message';

export interface UseConfirmActionOptions<T> {
  onConfirm: (target: T) => Promise<void>;
  onError?: (error: unknown, target: T) => string;
  closeOnError?: boolean;
}

/** Shared confirmation dialog state with synchronous single-flight execution guard. */
export function useConfirmAction<T>({
  onConfirm,
  onError,
  closeOnError = false,
}: UseConfirmActionOptions<T>) {
  const [target, setTarget] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refs = useRef({ target, onConfirm, onError, closeOnError, inFlight: false, mounted: true });

  useEffect(() => {
    Object.assign(refs.current, { target, onConfirm, onError, closeOnError });
  });
  useEffect(() => {
    const r = refs.current;
    r.mounted = true;
    return () => {
      r.mounted = false;
    };
  }, []);

  const request = useCallback((next: T) => {
    if (refs.current.inFlight) return;
    refs.current.target = next;
    setError(null);
    setTarget(next);
  }, []);

  const cancel = useCallback(() => {
    if (refs.current.inFlight) return;
    refs.current.target = null;
    setError(null);
    setTarget(null);
  }, []);

  const confirm = useCallback(async (): Promise<boolean> => {
    const r = refs.current;
    const current = r.target;
    if (!current || r.inFlight) return false;
    r.inFlight = true;
    if (r.mounted) {
      setBusy(true);
      setError(null);
    }
    try {
      await r.onConfirm(current);
      if (r.mounted) {
        r.target = null;
        setTarget(null);
      }
      return true;
    } catch (err) {
      if (r.mounted) {
        setError(r.onError ? r.onError(err, current) : errorMessage(err));
        if (r.closeOnError) {
          r.target = null;
          setTarget(null);
        }
      }
      return false;
    } finally {
      r.inFlight = false;
      if (r.mounted) setBusy(false);
    }
  }, []);

  return { target, busy, error, request, cancel, confirm, setError };
}
