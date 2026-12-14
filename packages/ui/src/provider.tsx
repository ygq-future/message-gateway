import type { ReactNode } from 'react';
import { ToastProvider, UiMotionProvider } from './components/feedback';
import { DrawerDraftGuard } from './components/drawer-draft-dialog';
import { TooltipProvider } from './components/overlays';
import { I18nProvider, type Locale } from './i18n';
import { ThemeProvider, type ThemeMode } from './theme';

export interface MgUiProviderProps {
  children: ReactNode;
  defaultTheme?: ThemeMode;
  defaultLocale?: Locale;
}

export function MgUiProvider({
  children,
  defaultTheme = 'system',
  defaultLocale = 'zh-CN',
}: MgUiProviderProps) {
  return (
    <I18nProvider defaultLocale={defaultLocale}>
      <ThemeProvider defaultTheme={defaultTheme}>
        <UiMotionProvider>
          <TooltipProvider>
            <ToastProvider>
              <DrawerDraftGuard>{children}</DrawerDraftGuard>
            </ToastProvider>
          </TooltipProvider>
        </UiMotionProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
