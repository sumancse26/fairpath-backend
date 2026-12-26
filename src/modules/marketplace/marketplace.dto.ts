import { z } from 'zod';

const id = z.coerce.number().int().positive();

export const marketplaceSearchSchema = z.object({
  origin_id: id,
  destination_id: id,
  date: z.iso.date(),
  travelers: z.coerce.number().int().min(1).max(10).default(1),
});
export type MarketplaceSearchQuery = z.infer<typeof marketplaceSearchSchema>;

export const bookingRefSchema = z.string().trim().min(4).max(50);
