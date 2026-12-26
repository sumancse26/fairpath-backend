import { z } from 'zod';
import { pageQuery } from '../../registries-rules/dto/registry.dto.js';

// Lookup values are exchanged as `lookup_dtl` ids (from GET /lookups).

const positiveId = z.number().int().positive();
const idParam = z.coerce.number().int().positive().optional();

export const idPathSchema = z.coerce.number().int().positive();
export const idempotencyKeySchema = z.string().trim().min(8).max(50);

const travelerSchema = z.object({
  /** TRAVELER_TYPE lookup id. */
  type_id: positiveId,
  name: z.string().trim().min(1).max(100),
  /** GENDER lookup id. */
  gender_id: positiveId,
  date_of_birth: z.iso.date().optional(),
  /** COUNTRY lookup id. */
  nationality_id: positiveId,
  /** The label of a held seat, e.g. A1. One traveler per held seat. */
  seat_label: z.string().trim().min(1).max(30),
});

export const createBookingSchema = z.object({
  hold_id: positiveId,
  travelers: z.array(travelerSchema).min(1).max(50),
  promo_code: z.string().trim().min(1).max(50).optional(),
  notes: z.string().trim().max(1000).optional(),
});
export type CreateBookingDto = z.infer<typeof createBookingSchema>;

export const bookingListQuerySchema = z.object({
  ...pageQuery,
  status_id: idParam,
  customer_profile_id: idParam,
  /** Matches the booking reference. */
  q: z.string().trim().min(1).max(50).optional(),
});
export type BookingListQuery = z.infer<typeof bookingListQuerySchema>;

// ---------------------------------------------------------------- payments

export const initiatePaymentSchema = z.object({
  booking_id: positiveId,
  /** PAYMENT_METHOD lookup id. */
  payment_method_id: positiveId,
  return_url: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .optional(),
});
export type InitiatePaymentDto = z.infer<typeof initiatePaymentSchema>;

/** What a gateway posts to the signed webhook. */
export const paymentWebhookSchema = z.object({
  gateway_txn_id: z.string().trim().min(1).max(100),
  status: z.enum(['SUCCESS', 'FAILED']),
  amount: z.number().int().nonnegative(),
  currency: z.string().trim().length(3).optional(),
});
export type PaymentWebhookDto = z.infer<typeof paymentWebhookSchema>;

// ----------------------------------------------------------------- refunds

export const refundListQuerySchema = z.object({
  ...pageQuery,
  status_id: idParam,
});
export type RefundListQuery = z.infer<typeof refundListQuerySchema>;

export const rejectRefundSchema = z.object({
  reason: z.string().trim().min(3).max(255),
});
export type RejectRefundDto = z.infer<typeof rejectRefundSchema>;

export const completeRefundSchema = z.object({
  /** Where it was confirmed, e.g. the provider's refund id. */
  note: z.string().trim().min(3).max(255),
});
export type CompleteRefundDto = z.infer<typeof completeRefundSchema>;

// ----------------------------------------------------------------- tickets

export const ticketNoSchema = z.string().trim().min(1).max(50);
/** The text of the scanned QR: `payload.signature`. */
export const ticketQrSchema = z.string().trim().max(2000).optional();
export const boardTicketSchema = z.object({ qr: ticketQrSchema }).optional();

// ------------------------------------------------------------ cancellation

/** The body is optional: no body (Express leaves it undefined) cancels everything. */
export const cancelBookingSchema = z
  .object({
    /** Booking item ids to cancel; omit to cancel every active item. */
    item_ids: z.array(positiveId).min(1).max(100).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .default({});
export type CancelBookingDto = z.infer<typeof cancelBookingSchema>;

// ------------------------------------------------------------- settlements

export const settlementListQuerySchema = z.object({
  ...pageQuery,
  status_id: idParam,
});
export type SettlementListQuery = z.infer<typeof settlementListQuerySchema>;

export const generateSettlementSchema = z
  .object({
    cycle_start: z.iso.date(),
    cycle_end: z.iso.date(),
  })
  .refine((v) => v.cycle_end >= v.cycle_start, {
    message: 'cycle_end cannot be before cycle_start',
    path: ['cycle_end'],
  });
export type GenerateSettlementDto = z.infer<typeof generateSettlementSchema>;
