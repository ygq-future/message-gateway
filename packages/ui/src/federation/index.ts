export type {
  ModuleDirectory,
  ModuleInvite,
  ModulePeer,
  ModulePeerPairResult,
  ModulePeerSource,
  ModulePeerStatus,
} from './types';

export {
  ModuleDirectoryError,
  createPairingInvite,
  fetchModuleDirectory,
  type FetchModuleDirectoryOptions,
  pairWithInvite,
  requestSsoHandoff,
  restoreLocalDefaults,
  revokeModulePeer,
  signOutEverywhere,
  type SsoHandoff,
  type SsoLogoutResult,
} from './client';

export {
  UntrustedModuleHandoffError,
  alignLoopbackUrl,
  buildModuleUrl,
  findModulePeer,
  getModuleDirectory,
  isTrustedHandoffUrl,
  navigationAdminUrl,
  openModule,
  resolveModuleUrl,
  setModuleDirectory,
  setModuleNavigationErrorHandler,
  setModuleNavigationGuard,
  type ModuleNavigationErrorHandler,
  type ModuleNavigationFailure,
  type ModuleNavigationGuard,
} from './registry';

export {
  toModuleLinks,
  useModuleConnections,
  type ModuleConnectionsController,
  type UseModuleConnectionsOptions,
} from './use-module-connections';
