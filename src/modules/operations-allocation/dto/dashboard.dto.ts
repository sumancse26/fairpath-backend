import { z } from 'zod';

export const dashboardQuerySchema = z.object({
  // Business day in Asia/Dhaka; today when omitted.
  date: z.iso.date().optional(),
});

export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;
