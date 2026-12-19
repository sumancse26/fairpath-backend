import { z } from 'zod';
import { pageQuery } from '../../registries-rules/dto/registry.dto.js';

const boolParam = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

const idParam = z.coerce.number().int().positive().optional();

/** An UPPER_SNAKE lookup code, e.g. SLEEPER_LOWER. */
const lookupCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{0,49}$/, 'must be an UPPER_SNAKE code');

/** A catalog business code, e.g. RT-DAC-CTG-EXP. */
const businessCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_.-]{0,49}$/, 'letters, digits, "_", "-" or "."');

const name = z.string().trim().min(1).max(100);
const positiveId = z.number().int().positive();
const search = z.string().trim().min(1).max(100).optional();

export const idPathSchema = z.coerce.number().int().positive();

// ---------------------------------------------------------------- offerings

export const offeringListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  selection_mode: lookupCode.optional(),
  is_active: boolParam,
  q: search,
});
export type OfferingListQuery = z.infer<typeof offeringListQuerySchema>;

export const createOfferingSchema = z.object({
  product_type_id: positiveId,
  name,
  /** `lookup_dtl` id of a SELECTION_MODE value (from GET /lookups). */
  selection_mode_id: positiveId,
  /** OFFERING_FEATURE codes, e.g. AC, WIFI. */
  features: z.array(lookupCode).max(50).default([]),
  is_active: z.boolean().default(true),
});
export type CreateOfferingDto = z.infer<typeof createOfferingSchema>;

// -------------------------------------------------------- layout templates

export const layoutListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  offering_id: idParam,
  status: lookupCode.optional(),
});
export type LayoutListQuery = z.infer<typeof layoutListQuerySchema>;

export const MAX_LAYOUT_CELLS = 500;

/**
 * One seat or berth on the grid. The lookup values are `lookup_dtl` ids
 * (from GET /lookups), not codes. Capacity 0 is allowed for structure cells
 * such as an aisle; sellable cells need at least 1 (checked in
 * `analyzeLayout`).
 */
const layoutCellSchema = z.object({
  row_index: z.number().int().min(0).max(500),
  col_index: z.number().int().min(0).max(500),
  cell_type_id: positiveId,
  unit_type_id: positiveId,
  position_id: positiveId,
  label: z.string().trim().max(30).default(''),
  capacity: z.number().int().min(0).max(1000).default(1),
});
export type LayoutCellDto = z.infer<typeof layoutCellSchema>;

export const createLayoutSchema = z.object({
  /** Omit or null to create a new template; an existing id updates that DRAFT. */
  id: positiveId.nullish(),
  template: z.object({
    /** Same as the top-level `id`; either place works. */
    id: positiveId.nullish(),
    product_type_id: positiveId,
    offering_id: positiveId,
    name,
  }),
  cells: z.array(layoutCellSchema).min(1).max(MAX_LAYOUT_CELLS),
});
export type CreateLayoutDto = z.infer<typeof createLayoutSchema>;

/** The template id to update, from `template.id` or the top-level `id`. */
export function layoutTargetId(dto: CreateLayoutDto): number | null {
  return dto.template.id ?? dto.id ?? null;
}

// --------------------------------------------------------------- resources

export const RESOURCE_STATUSES = [
  'ACTIVE',
  'MAINTENANCE',
  'INACTIVE',
  'RETIRED',
];

export const resourceListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  offering_id: idParam,
  status: lookupCode.optional(),
  q: search,
});
export type ResourceListQuery = z.infer<typeof resourceListQuerySchema>;

export const createResourceSchema = z.object({
  /** Omit or null to register a new resource; an existing id updates it. */
  id: positiveId.nullish(),
  product_type_id: positiveId,
  offering_id: positiveId,
  identifier: z.string().trim().min(1).max(100),
  registration_no: z.string().trim().min(1).max(50).nullish(),
  status: lookupCode.default('ACTIVE'),
  attributes: z.record(z.string(), z.unknown()).nullish(),
});
export type CreateResourceDto = z.infer<typeof createResourceSchema>;

// ----------------------------------------------------------- service lines

export const serviceLineListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  status: lookupCode.optional(),
  q: search,
});
export type ServiceLineListQuery = z.infer<typeof serviceLineListQuerySchema>;

const serviceStopSchema = z.object({
  seq: z.number().int().min(1).max(200),
  location_id: positiveId,
  offset_minutes: z
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 14),
  is_pickup_drop: z.boolean().default(true),
});

export const createServiceLineSchema = z.object({
  /** Same as `service_line.id`; either place works. */
  id: positiveId.nullish(),
  service_line: z.object({
    /** Omit or null to create; an existing id updates that service line. */
    id: positiveId.nullish(),
    product_type_id: positiveId,
    name,
    status: lookupCode.default('ACTIVE'),
  }),
  stops: z.array(serviceStopSchema).min(2).max(200),
});
export type CreateServiceLineDto = z.infer<typeof createServiceLineSchema>;

/** The service line id to update, from `service_line.id` or top-level `id`. */
export function serviceLineTargetId(dto: CreateServiceLineDto): number | null {
  return dto.service_line.id ?? dto.id ?? null;
}

// --------------------------------------------------------------- schedules

export const scheduleListQuerySchema = z.object({
  ...pageQuery,
  service_line_id: idParam,
  resource_id: idParam,
});
export type ScheduleListQuery = z.infer<typeof scheduleListQuerySchema>;

const isoDate = z.iso.date();

export const createScheduleSchema = z.object({
  /** Omit or null to create a schedule; an existing id updates it. */
  id: positiveId.nullish(),
  service_line_id: positiveId,
  resource_id: positiveId.nullish(),
  /** ISO weekdays: 1 = Monday ... 7 = Sunday. */
  days_of_week: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  /** HH:mm or HH:mm:ss, in the departure location's local time. */
  departure_time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'must be HH:mm or HH:mm:ss'),
  valid_from: isoDate,
  valid_to: isoDate,
});
export type CreateScheduleDto = z.infer<typeof createScheduleSchema>;

// -------------------------------------------------------------- fare rules

export const fareRuleListQuerySchema = z.object({
  ...pageQuery,
  offering_id: idParam,
  service_line_id: idParam,
  component_type: lookupCode.optional(),
  /** Defaults to active rules; `false` lists superseded versions. */
  is_active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(true),
});
export type FareRuleListQuery = z.infer<typeof fareRuleListQuerySchema>;

const instant = z.iso.datetime({ offset: true });

export const createFareRuleSchema = z.object({
  /**
   * Omit or null to add a fare rule. With the id of an existing rule, saves a
   * new version that supersedes it; the rule's identity (offering_id,
   * service_line_id, component_type, priority) must stay the same.
   */
  id: positiveId.nullish(),
  offering_id: positiveId,
  service_line_id: positiveId.nullish(),
  component_type: lookupCode,
  /** Minor currency units (150000 = 1500.00 BDT). */
  amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  /** Percentage points, e.g. 7.5. */
  percent: z.number().min(0).max(100).multipleOf(0.01).nullish(),
  condition: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().min(0).max(100_000),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO-4217 code'),
  valid_from: instant.nullish(),
  valid_to: instant.nullish(),
  is_active: z.boolean().default(true),
});
export type CreateFareRuleDto = z.infer<typeof createFareRuleSchema>;

// ------------------------------------------------------------- ancillaries

export const ancillaryListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  category: lookupCode.optional(),
  is_active: boolParam,
  q: search,
});
export type AncillaryListQuery = z.infer<typeof ancillaryListQuerySchema>;
