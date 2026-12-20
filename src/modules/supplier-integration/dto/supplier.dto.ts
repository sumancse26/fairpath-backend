import { z } from 'zod';
import { pageQuery } from '../../registries-rules/dto/registry.dto.js';
import { configProblem } from '../common/supplier-rules.js';

// Lookup values are exchanged as `lookup_dtl` ids (from GET /lookups), never as
// codes. The service checks each id belongs to the right lookup group.

const idParam = z.coerce.number().int().positive().optional();
const positiveId = z.number().int().positive();

// -------------------------------------------------------------- connections

export const supplierConnectionListQuerySchema = z.object({
  ...pageQuery,
  product_type_id: idParam,
  supply_mode_id: idParam,
  status_id: idParam,
  /** Matches part of the supplier name. */
  q: z.string().trim().min(1).max(100).optional(),
});
export type SupplierConnectionListQuery = z.infer<
  typeof supplierConnectionListQuerySchema
>;

/**
 * Read-only fields of the doc's SupplierConnection (id, tenant_id,
 * created_at, version) may be present, so a response can be posted back; they
 * are ignored. The tenant is always the caller's.
 */
export const createSupplierConnectionSchema = z.object({
  product_type_id: positiveId,
  supplier_name: z.string().trim().min(2).max(100),
  /** SUPPLY_MODE lookup id (supplier real-time or seat block). */
  supply_mode_id: positiveId,
  /** Base URL of the supplier's REST API; checked further by the service. */
  api_endpoint: z.string().trim().min(1).max(2048),
  /** SUPPLIER_AUTH_TYPE lookup id. */
  auth_type_id: positiveId,
  /** CONNECTION_STATUS lookup id. */
  status_id: positiveId,
  /** Headers, timeouts, circuit-breaker thresholds. Credential keys are masked on read. */
  config: z
    .record(z.string(), z.unknown())
    .default({})
    .superRefine((value, ctx) => {
      const problem = configProblem(value);
      if (problem) {
        ctx.addIssue({ code: 'custom', message: problem });
      }
    }),
});
export type CreateSupplierConnectionDto = z.infer<
  typeof createSupplierConnectionSchema
>;

// ----------------------------------------------------------------- mappings

export const externalMappingListQuerySchema = z.object({
  ...pageQuery,
  connection_id: idParam,
  /** ENTITY_TYPE lookup id (location, service line, offering, trip unit). */
  entity_type_id: idParam,
  internal_id: idParam,
  /** Exact supplier code. */
  external_code: z.string().trim().min(1).max(100).optional(),
});
export type ExternalMappingListQuery = z.infer<
  typeof externalMappingListQuerySchema
>;
