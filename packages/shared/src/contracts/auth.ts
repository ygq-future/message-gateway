export interface AuthStatus {
  ok: true;
  authenticated: boolean;
  needsPasswordSetup: boolean;
  mode: 'production' | 'local';
  mfaRequired?: boolean;
  mfaEnabled?: boolean;
}

export interface TwoFactorStatus {
  ok: true;
  enabled: boolean;
  enabledAt: string | null;
  remainingRecoveryCodes: number;
}

export interface TwoFactorSetupResponse {
  ok: true;
  secret: string;
  otpauthUri: string;
  expiresAt: string;
}

export interface TwoFactorRecoveryResponse {
  ok: true;
  recoveryCodes: string[];
  remainingRecoveryCodes: number;
}
