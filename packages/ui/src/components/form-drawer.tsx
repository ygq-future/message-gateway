import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { useDrawerCloseGuard, useDrawerDraft, type DrawerDraftController } from './drawer-drafts';
import { useFormSubmission } from './form-submission';
import { Button } from './forms';
import { Drawer, type DrawerSide } from './overlays';

export interface UseDrawerFormOptions<T> {
  /** Stable per-record key, e.g. `hub:routing:new` or `hub:routing:<id>`. */
  draftKey: string;
  /** Whether the drawer is currently open. */
  open: boolean;
  /** True for create flows (allows submitting clean/prefilled defaults). */
  isNew?: boolean;
  /** Memoized clean baseline for this record. */
  baseline: T;
  /** Current working draft value. */
  value: T;
  /** Custom equality comparison (defaults to structural equality). */
  equals?: (left: T, right: T) => boolean;
  /** Optional embedded child drawer draft key participating in close confirmation. */
  nestedDraftKey?: string;
  /** Called once when the drawer opens or switches record key to reset local form state. */
  onInitialize: (initialValue: T) => void;
  /** Called to close the drawer after close guard permits dismissal. */
  onClose: () => void;
  /** Async submit action guarded by `inFlightRef` and edit-mode dirty check. */
  onSubmit: () => Promise<void>;
  /** Optional error formatter (return `null` to skip inline footer error). */
  onError?: (error: unknown) => string | null;
}

export interface DrawerFormController<T> {
  draft: DrawerDraftController<T>;
  dirty: boolean;
  submitting: boolean;
  canSubmit: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  isInFlight: () => boolean;
  submit: () => Promise<void>;
  close: () => void;
  markSaved: (nextValue?: T) => void;
}

/**
 * Unified drawer form controller combining `useDrawerDraft`, `useDrawerCloseGuard`,
 * `initializedKeyRef` draft restoration, and `useFormSubmission`.
 */
export function useDrawerForm<T>({
  draftKey,
  open,
  isNew = false,
  baseline,
  value,
  equals,
  nestedDraftKey,
  onInitialize,
  onClose,
  onSubmit,
  onError,
}: UseDrawerFormOptions<T>): DrawerFormController<T> {
  const initializedKeyRef = useRef<string | null>(null);
  const onInitializeRef = useRef(onInitialize);

  useEffect(() => {
    onInitializeRef.current = onInitialize;
  });

  const draft = useDrawerDraft({
    key: draftKey,
    baseline,
    value,
    enabled: open,
    equals,
  });

  const submission = useFormSubmission<[], void>({
    isDirty: draft.dirty,
    allowCleanSubmit: isNew,
    onSubmit,
    onError,
  });

  const {
    isInFlight: isSubmissionInFlight,
    submitting: isSubmissionSubmitting,
    setError: setSubmissionError,
    submit: submitForm,
  } = submission;

  const isSaving = useCallback(
    () => isSubmissionInFlight() || isSubmissionSubmitting,
    [isSubmissionInFlight, isSubmissionSubmitting],
  );

  const close = useDrawerCloseGuard({
    isDirty: draft.isDirty,
    saving: isSaving,
    nestedDraftKey,
    onClose,
    onDiscard: draft.discard,
    onRetain: draft.retain,
  });

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current === draftKey) return;
    initializedKeyRef.current = draftKey;
    onInitializeRef.current(draft.restoredValue ?? draft.baselineValue);
    setSubmissionError(null);
  }, [open, draftKey, draft.baselineValue, draft.restoredValue, setSubmissionError]);

  const submit = useCallback(async () => {
    await submitForm();
  }, [submitForm]);

  return {
    draft,
    dirty: draft.dirty,
    submitting: submission.submitting,
    canSubmit: submission.canSubmit,
    error: submission.error,
    setError: submission.setError,
    isInFlight: submission.isInFlight,
    submit,
    close,
    markSaved: draft.markSaved,
  };
}

export interface FormDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  side?: DrawerSide;
  /** HTML id linking the pinned footer submit button to the form inside the drawer body. */
  formId?: string;
  /** Prevents dismissal and disables controls while a save is in flight. */
  saving?: boolean;
  /** Disables the primary submit button (e.g. clean edit form or missing prerequisites). */
  submitDisabled?: boolean;
  submitLabel?: string;
  cancelLabel?: string;
  /** Optional inline error banner pinned above the sticky footer actions. */
  error?: string | null;
  /** Left-aligned slot in the footer (e.g. Delete button or unsaved indicator). */
  footerLeading?: ReactNode;
  /** Extra buttons rendered before Cancel/Save (e.g. Verify button). */
  footerExtra?: ReactNode;
  /** Optional click handler when no `<form>` element is associated via `formId`. */
  onSubmitClick?: () => void;
  /** Guarded close handler (defaults to `onOpenChange(false)`). */
  onClose?: () => void;
  /** When true, hides the default Cancel/Save footer (e.g. post-create summary view). */
  hideFooter?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Standard drawer shell for create/edit forms with a pinned footer error banner,
 * aligned Cancel/Save actions, and consistent dismissal blocking while saving.
 */
export function FormDrawer({
  open,
  onOpenChange,
  title,
  description,
  side = 'responsive',
  formId,
  saving = false,
  submitDisabled = false,
  submitLabel,
  cancelLabel,
  error,
  footerLeading,
  footerExtra,
  onSubmitClick,
  onClose,
  hideFooter = false,
  className,
  children,
}: FormDrawerProps) {
  const { t } = useI18n();
  const handleClose = onClose ?? (() => onOpenChange(false));

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else handleClose();
      }}
      title={title}
      description={description}
      side={side}
      saving={saving}
      footerError={hideFooter ? null : error}
      className={className}
      footer={
        hideFooter ? undefined : (
          <>
            {footerLeading ? (
              <div className={cn('mr-auto flex items-center gap-2')}>{footerLeading}</div>
            ) : null}
            {footerExtra}
            <Button type="button" variant="outline" onClick={handleClose} disabled={saving}>
              {cancelLabel ?? t('common.action.cancel')}
            </Button>
            <Button
              type={formId ? 'submit' : 'button'}
              form={formId}
              variant="primary"
              loading={saving}
              disabled={submitDisabled}
              onClick={formId ? undefined : onSubmitClick}
            >
              {submitLabel ?? t('common.action.save')}
            </Button>
          </>
        )
      }
    >
      {children}
    </Drawer>
  );
}
