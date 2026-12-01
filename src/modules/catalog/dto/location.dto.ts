import { z } from 'zod';

export const locationListQuerySchema = z.object({
  sort: z.string().optional().default('name:asc'),
  search: z.string().trim().optional(),
  parent_id: z.coerce.number().int().positive().optional(),
  /** A numeric lookup id or a lookup code. */
  location_type: z.string().trim().min(1).optional(),
});

export type LocationListQueryType = z.infer<typeof locationListQuerySchema>;
