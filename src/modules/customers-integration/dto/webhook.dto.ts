import { z } from 'zod';
import { isInternalHost } from '../common/url-safety.js';

export const EVENT_TYPE_CODES = [
  'OTP_LOGIN',
  'BOOKING_HELD',
  'BOOKING_EXPIRED',
  'BOOKING_CONFIRMED',
  'BOOKING_CANCELLED',
  'PAYMENT_CAPTURED',
  'PAYMENT_FAILED',
  'TICKET_ISSUED',
  'TICKET_VOIDED',
  'REFUND_PROCESSED',
  'TRIP_OPENED',
  'TRIP_DELAYED',
  'TRIP_CANCELLED',
  'TRIP_DEPARTED',
  'TRIP_COMPLETED',
  'SETTLEMENT_APPROVED',
  'SETTLEMENT_PAID',
  'KYC_VERIFIED',
  'KYC_REJECTED',
] as const;

const webhookUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !isInternalHost(url.hostname)
      );
    } catch {
      return false;
    }
  }, 'URL must be a public https address');

export const createWebhookSchema = z.object({
  url: webhookUrlSchema,
  event_types: z.array(z.enum(EVENT_TYPE_CODES)).min(1, 'Choose at least one event type'),
  is_active: z.boolean().default(true),
});

export type CreateWebhookDto = z.infer<typeof createWebhookSchema>;
