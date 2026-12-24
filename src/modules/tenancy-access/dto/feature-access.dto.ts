import { z } from 'zod';

export const accessIdParamSchema = z.coerce.number().int().min(1);

export const accessUserQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type AccessUserQuerySchema = z.infer<typeof accessUserQuerySchema>;

export const setFeaturesSchema = z.object({
  // Replaces the direct grants of the role or user.
  feature_ids: z
    .array(z.coerce.number().int().min(1))
    .max(500)
    .transform((ids) => [...new Set(ids)]),
});

export type SetFeaturesSchema = z.infer<typeof setFeaturesSchema>;
