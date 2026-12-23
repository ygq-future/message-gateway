import type { GuardStatus } from './guard';
import type { ProxyHealthSnapshot } from './proxy-health';

export const SERVER_EVENTS_PATH = '/api/events';
export const SERVER_EVENT_HEARTBEAT_MS = 15_000;

export type MailMonitoringSnapshot =
  | { mode: 'idle'; folders: string[]; total: number }
  | { mode: 'polling' | 'connecting' | 'syncing' | 'reconnecting' | 'error' };

export type ServerEvent =
  | { type: 'mail.monitoring'; monitoring: Record<string, MailMonitoringSnapshot> }
  | { type: 'mail.logs'; accountId: string }
  | { type: 'delivery.changed'; ids: string[] }
  | { type: 'outbox.changed'; ids: string[] }
  | { type: 'guard.status'; status: GuardStatus }
  | { type: 'binding.session'; sessionId: string; status: string }
  | { type: 'proxy.status'; snapshot: ProxyHealthSnapshot };

export type ServerEventType = ServerEvent['type'];
