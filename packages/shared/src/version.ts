import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };

export const APP_VERSION: string = pkg.version;

export const serviceNameSchema = z.enum([
  'mail-collector',
  'webhook-hub',
  'webhook-hub-public',
  'chat-gateway',
  'launcher',
]);
export type ServiceName = z.infer<typeof serviceNameSchema>;

export const healthPayloadSchema = z.object({
  ok: z.literal(true),
  service: serviceNameSchema,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  status: z.literal('skeleton'),
});
export type HealthPayload = z.infer<typeof healthPayloadSchema>;

export function createHealthPayload(service: ServiceName): HealthPayload {
  return {
    ok: true,
    service,
    version: APP_VERSION,
    status: 'skeleton',
  };
}
