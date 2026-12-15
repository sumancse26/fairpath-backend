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
  code: businessCode,
  name,
  selection_mode: lookupCode,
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

const layoutCellSchema = z.object({
  /** Client key so cells can reference a parent before ids exist. */
  ref: z.string().trim().min(1).max(50).optional(),
  parent_ref: z.string().trim().min(1).max(50).nullish(),
  part_no: z.number().int().min(1).max(20).default(1),
  row_index: z.number().int().min(0).max(500),
  col_index: z.number().int().min(0).max(500),
  cell_type_code: lookupCode,
  unit_type_code: lookupCode,
  label: z.string().trim().max(30).default(''),
  position_code: lookupCode,
  level: z.number().int().min(1).max(10).default(1),
  group_id: z.string().trim().max(50).default(''),
  price_tier: lookupCode.default('STANDARD'),
  flags: z.array(lookupCode).max(20).default([]),
  sell_mode: lookupCode.default('WHOLE_ONLY'),
  capacity: z.number().int().min(0).max(1000).default(1),
  attributes: z.record(z.string(), z.unknown()).nullish(),
});
export type LayoutCellDto = z.infer<typeof layoutCellSchema>;

export const createLayoutSchema = z.object({
  template: z.object({
    product_type_id: positiveId,
    offering_id: positiveId,
    name,
  }),
  cells: z.array(layoutCellSchema).min(1).max(MAX_LAYOUT_CELLS),
});
export type CreateLayoutDto = z.infer<typeof createLayoutSchema>;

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
  service_line: z.object({
    product_type_id: positiveId,
    code: businessCode,
    name,
    status: lookupCode.default('ACTIVE'),
  }),
  stops: z.array(serviceStopSchema).min(2).max(200),
});
export type CreateServiceLineDto = z.infer<typeof createServiceLineSchema>;

// --------------------------------------------------------------- schedules

export const scheduleListQuerySchema = z.object({
  ...pageQuery,
  service_line_id: idParam,
  resource_id: idParam,
});
export type ScheduleListQuery = z.infer<typeof scheduleListQuerySchema>;

const isoDate = z.iso.date();

export const createScheduleSchema = z.object({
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
