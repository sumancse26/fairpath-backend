import { z } from 'zod';

export const GENDER_CODES = ['MALE', 'FEMALE', 'OTHER'] as const;
export const TRAVELER_TYPE_CODES = ['ADULT', 'CHILD', 'INFANT', 'SENIOR'] as const;

/** Only consent and display name are editable; ids and timestamps in the body are ignored. */
export const updateProfileSchema = z
  .object({
    display_name: z.string().trim().min(1).max(100).optional(),
    consent_marketing: z.boolean().optional(),
    consent_data_share: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Provide at least one field to update',
  });

export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, 'Invalid date');

export const createSavedTravelerSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(100),
  gender: z.enum(GENDER_CODES),
  date_of_birth: dateOnly
    .refine((s) => new Date(`${s}T00:00:00Z`) <= new Date(), {
      message: 'Date of birth cannot be in the future',
    })
    .refine((s) => s >= '1900-01-01', {
      message: 'Date of birth must be on or after 1900-01-01',
    })
    .optional(),
  /** ISO 3166-1 alpha-2, e.g. "BD". */
  nationality: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Nationality must be a 2-letter ISO country code'),
  traveler_type: z.enum(TRAVELER_TYPE_CODES).default('ADULT'),
});

export type CreateSavedTravelerDto = z.infer<typeof createSavedTravelerSchema>;

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional(),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;

/** Staff naming a customer profile on `/customers/me`; customers ignore it. */
export const staffProfileQuerySchema = z.object({
  profile_id: z
    .string()
    .regex(/^[1-9]\d{0,18}$/, 'profile_id must be a positive integer')
    .optional(),
});

export type StaffProfileQuery = z.infer<typeof staffProfileQuerySchema>;

/** Staff view: the same paging, optionally narrowed to one customer profile. */
export const staffSavedTravelersQuerySchema = pageQuerySchema.extend({
  profile_id: z
    .string()
    .regex(/^[1-9]\d{0,18}$/, 'profile_id must be a positive integer')
    .optional(),
});

export type StaffSavedTravelersQuery = z.infer<
  typeof staffSavedTravelersQuerySchema
>;
