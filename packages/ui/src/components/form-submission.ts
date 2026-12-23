import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseFormSubmissionOptions<TArgs extends unknown[], TResult> {
  /** Whether the form currently differs from its clean baseline. */
  isDirty?: boolean;
  /**
   * When false (edit mode default), submitting while clean short-circuits before calling
   * `onSubmit`. Set true for create flows, password/auth forms, and one-shot actions.
   */
  allowCleanSubmit?: boolean;
  /** Async action invoked only when no submission is in flight and the dirty check passes. */
  onSubmit: (...args: TArgs) => Promise<TResult>;
  /**
   * Optional error formatter. Return `null` to suppress storing an inline error (e.g. when the
   * caller already reports failures through a toast).
   */
  onError?: (error: unknown) => string | null;
}

export interface FormSubmissionController<TArgs extends unknown[], TResult> {
  submitting: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  /** True when the form can accept a submit (not in flight, and dirty or clean submit allowed). */
  canSubmit: boolean;
  /** Synchronous in-flight check safe inside event handlers before the next render. */
  isInFlight: () => boolean;
  /**
   * Runs `onSubmit` behind a synchronous `inFlightRef` lock and optional dirty guard.
   * Returns `undefined` when skipped (already running or clean in edit mode) or when `onSubmit` throws.
   */
  submit: (...args: TArgs) => Promise<TResult | undefined>;
}

function defaultFormatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Shared single-flight form submission hook.
 *
 * Uses a synchronous ref lock so double clicks or repeated Enter presses in the same tick
 * cannot trigger duplicate requests before React commits `disabled`.
 */
export function useFormSubmission<TArgs extends unknown[] = [], TResult = void>({
  isDirty = true,
  allowCleanSubmit = false,
  onSubmit,
  onError,
}: UseFormSubmissionOptions<TArgs, TResult>): FormSubmissionController<TArgs, TResult> {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const isDirtyRef = useRef(isDirty);
  const allowCleanRef = useRef(allowCleanSubmit);
  const onSubmitRef = useRef(onSubmit);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    isDirtyRef.current = isDirty;
    allowCleanRef.current = allowCleanSubmit;
    onSubmitRef.current = onSubmit;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isInFlight = useCallback(() => inFlightRef.current, []);

  const submit = useCallback(async (...args: TArgs): Promise<TResult | undefined> => {
    if (inFlightRef.current) return undefined;
    if (!allowCleanRef.current && !isDirtyRef.current) return undefined;
    inFlightRef.current = true;
    if (mountedRef.current) {
      setSubmitting(true);
      setError(null);
    }
    try {
      return await onSubmitRef.current(...args);
    } catch (err) {
      if (mountedRef.current) {
        const formatted = onErrorRef.current ? onErrorRef.current(err) : defaultFormatError(err);
        if (formatted !== null) setError(formatted);
      }
      return undefined;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }, []);

  const canSubmit = !submitting && (allowCleanSubmit || isDirty);

  return {
    submitting,
    error,
    setError,
    canSubmit,
    isInFlight,
    submit,
  };
}
