export { cn, type ClassValue } from './cn';
export {
  AnimatedNotice,
  SlidingHighlight,
  AutoHeight,
  ListItem,
  ListPresence,
} from './components/motion';

export {
  ThemeToggle,
  type ResolvedTheme,
  type StorageLike,
  type ThemeContextValue,
  type ThemeMode,
  type ThemeProviderProps,
  type ThemeToggleProps,
} from './theme';

export {
  LocaleToggle,
  createTranslator,
  useI18n,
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
  PASSWORD_MANAGER_IGNORE,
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
  type ConfirmDialogProps,
  type DialogProps,
  type DrawerProps,
  type DrawerSide,
  type PopoverProps,
  type TooltipProps,
  type TooltipProviderProps,
} from './components/overlays';

export {
  clearDrawerDrafts,
  drawerDraftsEqual,
  focusDrawerField,
  focusFirstInvalid,
  readDrawerDraft,
  useDrawerCloseGuard,
  useDrawerDraft,
  type DrawerCloseGuardOptions,
  type DrawerDraftAction,
  type DrawerDraftController,
  type UseDrawerDraftOptions,
} from './components/drawer-drafts';

export {
  useFormSubmission,
  type FormSubmissionController,
  type UseFormSubmissionOptions,
} from './components/form-submission';

export {
  FormDrawer,
  useDrawerForm,
  type DrawerFormController,
  type FormDrawerProps,
  type UseDrawerFormOptions,
} from './components/form-drawer';

export {
  Tabs,
  useToast,
  type TabItem,
  type TabsProps,
  type ToastInput,
  type ToastProviderProps,
  type ToastTone,
  type UiMotionProviderProps,
} from './components/feedback';

export {
  Badge,
  EmptyState,
  ResponsiveTable,
  ScrollArea,
  Skeleton,
  type BadgeProps,
  type BadgeTone,
  type EmptyStateProps,
  type ResponsiveTableProps,
  type ScrollAreaProps,
  type SkeletonProps,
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

export { sectionPath, useSectionRoute, type SectionRoute } from './router';
