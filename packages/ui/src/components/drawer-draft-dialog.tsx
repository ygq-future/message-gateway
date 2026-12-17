import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Dialog } from './overlays';
import { Button } from './forms';
import { useI18n } from '../i18n';
import {
  getActiveDrawerDraftDialog,
  hasDirtyDrawerDrafts,
  rejectAllDrawerDraftDialogs,
  resolveDrawerDraftDialog,
  subscribeDrawerDraftDialogs,
  subscribeDrawerDrafts,
} from './drawer-drafts';

const emptyDialog = () => null;

/**
 * Owns the single continue/discard/retain prompt used by drawer close, section navigation
 * and cross-module guards, plus the `beforeunload` safety net while drafts are unsaved.
 */
export function DrawerDraftGuard({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const request = useSyncExternalStore(
    subscribeDrawerDraftDialogs,
    getActiveDrawerDraftDialog,
    emptyDialog,
  );
  const dirty = useSyncExternalStore(subscribeDrawerDrafts, hasDirtyDrawerDrafts, () => false);

  useEffect(() => {
    if (!dirty || typeof window === 'undefined') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => () => rejectAllDrawerDraftDialogs(), []);

  return (
    <>
      {children}
      <Dialog
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) resolveDrawerDraftDialog('continue');
        }}
        title={t('common.drawer.unsavedTitle')}
        size="sm"
        footer={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => resolveDrawerDraftDialog('continue')}
            >
              {t('common.drawer.continueEditing')}
            </Button>
            <Button size="sm" variant="danger" onClick={() => resolveDrawerDraftDialog('discard')}>
              {t('common.drawer.discard')}
            </Button>
            {request?.allowRetain ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => resolveDrawerDraftDialog('retain')}
              >
                {t('common.drawer.retain')}
              </Button>
            ) : null}
          </>
        }
      >
        <p className="text-xs leading-relaxed text-fg-muted">
          {request?.allowRetain ? t('common.drawer.retainHint') : t('common.drawer.leaveHint')}
        </p>
      </Dialog>
    </>
  );
}
