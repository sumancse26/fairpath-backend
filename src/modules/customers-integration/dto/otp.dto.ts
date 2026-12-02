import { z } from 'zod';

/** Trimmed and lower-cased, so "A@x.com" and "a@x.com" are the same customer. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(100)
  .pipe(z.email('A valid email address is required'));

/**
 * Optional tenant id, as a number (`1`) or numeric string (`"1"`). Kept as
 * text: ids are BIGINT, and the tenant resolver checks range and format.
 */
// The validation pipe prefixes the field name: "tenant_id: must be ...".
const TENANT_ID_MESSAGE = 'must be a positive integer';
const tenantIdSchema = z
  .union([
    z.number(TENANT_ID_MESSAGE).int(TENANT_ID_MESSAGE).positive(TENANT_ID_MESSAGE),
    z.string(TENANT_ID_MESSAGE).trim().regex(/^\d+$/, TENANT_ID_MESSAGE),
  ])
  .transform(String)
  .optional();

export const sendOtpSchema = z.object({
  email: emailSchema,
  tenant_id: tenantIdSchema,
});

export type SendOtpDto = z.infer<typeof sendOtpSchema>;

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
  tenant_id: tenantIdSchema,
});

export type VerifyOtpDto = z.infer<typeof verifyOtpSchema>;
