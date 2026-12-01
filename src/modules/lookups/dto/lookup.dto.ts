import { z } from 'zod';

/**
 * `?ids=[3,2]`, `?ids=3,2`, `?ids=3` or `?ids=3&ids=2` → [3, 2]
 * (de-duplicated, order kept).
 */
export const lookupQuerySchema = z.object({
  ids: z
    .union([z.string(), z.array(z.string())])
    .transform((v) =>
      (Array.isArray(v) ? v : [v])
        .flatMap((s) => s.replace(/[[\]]/g, '').split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(
          z
            .string()
            .regex(/^[1-9]\d*$/, 'Lookup ids must be positive integers')
            .transform(Number),
        )
        .min(1, 'At least one lookup id is required')
        .max(50, 'At most 50 lookup ids per request'),
    )
    .transform((ids) => [...new Set(ids)]),
});

export type LookupQueryType = z.infer<typeof lookupQuerySchema>;
