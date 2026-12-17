import { z } from 'zod';
import { pageQuery } from '../../registries-rules/dto/registry.dto.js';

// Lookup values are exchanged as `lookup_dtl` ids (from GET /lookups), never
// as codes. The service checks each id belongs to the right lookup group.

const positiveId = z.number().int().positive();
const idParam = z.coerce.number().int().positive().optional();
const isoDate = z.iso.date();
const instant = z.iso.datetime({ offset: true });

export const idPathSchema = z.coerce.number().int().positive();

// ------------------------------------------------------------------- trips

export const MAX_GENERATE_DAYS = 31;

export const tripListQuerySchema = z.object({
  ...pageQuery,
  service_line_id: idParam,
  resource_id: idParam,
  status_id: idParam,
  date_from: isoDate.optional(),
  date_to: isoDate.optional(),
});
export type TripListQuery = z.infer<typeof tripListQuerySchema>;

export const tripSearchQuerySchema = z.object({
  ...pageQuery,
  origin_id: z.coerce.number().int().positive(),
  destination_id: z.coerce.number().int().positive(),
  date: isoDate,
  travelers: z.coerce.number().int().min(1).max(20).default(1),
  offering_id: idParam,
});
export type TripSearchQuery = z.infer<typeof tripSearchQuerySchema>;

export const seatmapQuerySchema = z.object({
  /** Staff only: show just this inventory pool. */
  pool_id: idParam,
});
export type SeatmapQuery = z.infer<typeof seatmapQuerySchema>;

export const tripChangesQuerySchema = z.object({ ...pageQuery });
export type TripChangesQuery = z.infer<typeof tripChangesQuerySchema>;

export const generateTripsSchema = z
  .object({
    schedule_id: positiveId,
    from_date: isoDate,
    to_date: isoDate,
    /** SUPPLY_MODE lookup id; defaults to PLATFORM_OWNED. */
    supply_mode_id: positiveId.nullish(),
  })
  .refine((v) => v.to_date >= v.from_date, {
    message: 'to_date cannot be before from_date',
    path: ['to_date'],
  })
  .refine(
    (v) =>
      (Date.parse(v.to_date) - Date.parse(v.from_date)) / 86_400_000 <
      MAX_GENERATE_DAYS,
    {
      message: `The range can span at most ${MAX_GENERATE_DAYS} days`,
      path: ['to_date'],
    },
  );
export type GenerateTripsDto = z.infer<typeof generateTripsSchema>;

export const tripStatusSchema = z.object({
  /** TRIP_STATUS lookup id to move the trip to. */
  status_id: positiveId,
  reason: z.string().trim().min(1).max(500).nullish(),
});
export type TripStatusDto = z.infer<typeof tripStatusSchema>;

export const tripDelaySchema = z.object({
  /** Minutes to push the stop times back (negative moves them earlier). */
  delay_minutes: z
    .number()
    .int()
    .min(-720)
    .max(720)
    .refine((v) => v !== 0, 'must not be 0'),
  /** First stop to shift; later stops move too. Defaults to the first stop. */
  from_stop_seq: positiveId.nullish(),
  reason: z.string().trim().min(1).max(500).nullish(),
});
export type TripDelayDto = z.infer<typeof tripDelaySchema>;

export const swapResourceSchema = z.object({
  new_resource_id: positiveId,
  reason: z.string().trim().min(1).max(500).nullish(),
});
export type SwapResourceDto = z.infer<typeof swapResourceSchema>;

// ------------------------------------------------------------------- holds

export const MAX_HOLD_UNITS = 20;

export const createHoldSchema = z.object({
  trip_id: positiveId,
  unit_ids: z.array(positiveId).min(1).max(MAX_HOLD_UNITS),
  /** Staff only: the customer profile the hold is for. A customer's own profile is used automatically. */
  profile_id: positiveId.nullish(),
});
export type CreateHoldDto = z.infer<typeof createHoldSchema>;

export const idempotencyKeySchema = z.string().trim().min(8).max(50);

// -------------------------------------------------------------- allocation

export const moveUnitsSchema = z.object({
  trip_id: positiveId,
  trip_unit_ids: z.array(positiveId).min(1).max(500),
  /** ALLOCATION_POOL lookup id. */
  to_pool_id: positiveId,
  reason: z.string().trim().min(1).max(500).nullish(),
});
export type MoveUnitsDto = z.infer<typeof moveUnitsSchema>;

export const allocationRuleListQuerySchema = z.object({
  ...pageQuery,
  pool_id: idParam,
  scope_type_id: idParam,
  branch_id: idParam,
  agent_id: idParam,
});
export type AllocationRuleListQuery = z.infer<
  typeof allocationRuleListQuerySchema
>;

export const saveAllocationRuleSchema = z.object({
  /** Omit or null to create a rule; an existing id updates it. */
  id: positiveId.nullish(),
  branch_id: positiveId.nullish(),
  agent_id: positiveId.nullish(),
  /** SCOPE_TYPE lookup id, with the id of the thing it points at in `scope_id`. */
  scope_type_id: positiveId,
  scope_id: positiveId,
  /** ALLOCATION_POOL lookup id the quota goes to. */
  pool_id: positiveId,
  /** ALLOCATION_MODE lookup id (fixed, flexible, release on time). */
  allocation_mode_id: positiveId,
  /** UNIT_TYPE lookup ids the quota counts; empty means any unit. */
  quota_unit_ids: z.array(positiveId).max(50).default([]),
  quota_count: z.number().int().min(1).max(10_000),
  release_at: instant.nullish(),
  release_to_pool_id: positiveId.nullish(),
});
export type SaveAllocationRuleDto = z.infer<typeof saveAllocationRuleSchema>;

export const allocationEventListQuerySchema = z.object({
  ...pageQuery,
  trip_id: idParam,
  trip_unit_id: idParam,
});
export type AllocationEventListQuery = z.infer<
  typeof allocationEventListQuerySchema
>;

export const holdListQuerySchema = z.object({
  ...pageQuery,
  trip_id: idParam,
  status_id: idParam,
  profile_id: idParam,
});
export type HoldListQuery = z.infer<typeof holdListQuerySchema>;
