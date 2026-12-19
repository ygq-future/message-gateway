export { cn, type ClassValue } from './cn';
export {
  AnimatedNotice,
  AnimatedSwap,
  SlidingHighlight,
  AutoHeight,
  ListItem,
  ListPresence,
} from './components/motion';

export {
  THEME_ANTI_FOUC_SCRIPT,
  THEME_STORAGE_KEY,
  ThemeProvider,
  ThemeToggle,
  applyThemeToDocument,
  colorSchemeMetaContent,
  getSystemPrefersDark,
  isThemeMode,
  nextThemeMode,
  parseThemeMode,
  readStoredTheme,
  resolveTheme,
  useTheme,
  writeStoredTheme,
  type ResolvedTheme,
  type StorageLike,
  type ThemeContextValue,
  type ThemeMode,
  type ThemeProviderProps,
  type ThemeToggleProps,
} from './theme';

export {
  DEFAULT_LOCALE,
  DICTIONARY_NAMESPACES,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  LocaleToggle,
  SUPPORTED_LOCALES,
  applyLocaleToDocument,
  createTranslator,
  getCatalogKeys,
  interpolate,
  isLocale,
  parseLocale,
  readStoredLocale,
  translateRaw,
  useI18n,
  writeStoredLocale,
  type ExtractPlaceholders,
  type I18nContextValue,
  type I18nNamespace,
  type I18nProviderProps,
  type Locale,
  type LocaleToggleProps,
  type TranslateFn,
  type TranslationCatalog,
  type TranslationKey,
  type TranslationParams,
  type VerifyLocaleDict,
} from './i18n';

export {
  Button,
  Checkbox,
  FormField,
  Input,
  SecretInput,
  RadioGroup,
  StickyFormActions,
  Switch,
  Textarea,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
  type CheckboxProps,
  type FormFieldProps,
  type FormFieldRenderProps,
  type InputProps,
  type SecretInputProps,
  type StickyFormActionsProps,
  type SwitchProps,
  type RadioGroupProps,
  type RadioOption,
  type TextareaProps,
} from './components/forms';
export { Select, type SelectOption, type SelectProps } from './components/select';

export {
  ConfirmDialog,
  Dialog,
  Drawer,
  DrawerPresence,
  Popover,
  Tooltip,
  TooltipProvider,
  type ConfirmDialogProps,
  type DialogProps,
  type DrawerProps,
  type DrawerSide,
  type PopoverProps,
  type TooltipProps,
  type TooltipProviderProps,
} from './components/overlays';

export { DrawerDraftGuard } from './components/drawer-draft-dialog';

export {
  clearDrawerDrafts,
  confirmDiscardDrawerDrafts,
  discardDrawerDraft,
  drawerDraftsEqual,
  focusDrawerField,
  focusFirstInvalid,
  hasActiveDirtyDrawerDrafts,
  hasDirtyDrawerDrafts,
  readDrawerDraft,
  registerActiveDrawerDraft,
  requestDrawerDraftResolution,
  resolveDrawerDraftsForNavigation,
  retainDrawerDraft,
  useDrawerCloseGuard,
  useDrawerDraft,
  type DrawerCloseGuardOptions,
  type DrawerDraftAction,
  type DrawerDraftController,
  type UseDrawerDraftOptions,
} from './components/drawer-drafts';

export {
  StepWizard,
  Tabs,
  ToastProvider,
  UiMotionProvider,
  useToast,
  type StepWizardProps,
  type TabItem,
  type TabsProps,
  type ToastInput,
  type ToastProviderProps,
  type ToastTone,
  type UiMotionProviderProps,
  type WizardStep,
} from './components/feedback';

export {
  Badge,
  EmptyState,
  ResponsiveTable,
  ScrollArea,
  Skeleton,
  StatCard,
  type BadgeProps,
  type BadgeTone,
  type EmptyStateProps,
  type ResponsiveTableProps,
  type ScrollAreaProps,
  type SkeletonProps,
  type StatCardProps,
  type TableColumn,
} from './components/data-display';
export {
  CodeBlock,
  DiffHighlight,
  type CodeBlockProps,
  type DiffHighlightProps,
  type DiffSegment,
  type DiffSegmentKind,
} from './components/code-preview';

export {
  AppShell,
  PageHeader,
  type AppShellProps,
  type NavItem,
  type PageHeaderProps,
} from './components/shell';

export {
  FirstRunSetupView,
  SessionLoader,
  LoginView,
  type FirstRunSetupViewProps,
  type LoginViewProps,
} from './components/auth-views';

export { MgUiProvider, type MgUiProviderProps } from './provider';

export { resolveSection, sectionPath, useSectionRoute, type SectionRoute } from './router';
