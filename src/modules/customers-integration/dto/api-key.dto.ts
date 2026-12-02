import { z } from 'zod';
import { normalizeOrigin } from '../common/url-safety.js';

export const API_KEY_TYPE_CODES = ['PUBLISHABLE', 'SECRET', 'AGENT'] as const;
export const API_SCOPE_CODES = [
  'TRIP_READ',
  'HOLD_WRITE',
  'BOOKING_READ',
  'BOOKING_WRITE',
  'PAYMENT_READ',
  'TICKET_READ',
  'REFUND_WRITE',
  'WEBHOOK_MANAGE',
] as const;

/**
 * An origin is scheme + host (+ port): no path, query or credentials.
 * Stored in browser form (`https://Example.com:443/` -> `https://example.com`)
 * so it matches the `Origin` header browsers send.
 */
const originSchema = z
  .string()
  .max(255)
  .transform((value, ctx) => {
    const origin = normalizeOrigin(value);
    if (!origin) {
      ctx.addIssue({
        code: 'custom',
        message: 'Origin must look like https://example.com',
      });
      return z.NEVER;
    }
    return origin;
  });

export const createApiKeySchema = z
  .object({
    key_type: z.enum(API_KEY_TYPE_CODES),
    agent_id: z.coerce.number().int().min(1).nullish(),
    allowed_origins: z.array(originSchema).max(20).default([]),
    scopes: z.array(z.enum(API_SCOPE_CODES)).max(API_SCOPE_CODES.length).default([]),
    is_active: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.key_type === 'AGENT' && !value.agent_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['agent_id'],
        message: 'agent_id is required for AGENT keys',
      });
    }
    if (value.key_type !== 'AGENT' && value.agent_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['agent_id'],
        message: 'agent_id is only allowed for AGENT keys',
      });
    }
  });

export type CreateApiKeyDto = z.infer<typeof createApiKeySchema>;

export const listQuerySchema = z.object({
  // Bounded so `skip = (page - 1) * limit` stays a safe integer for the database.
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;
