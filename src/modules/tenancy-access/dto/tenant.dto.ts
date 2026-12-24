import { z } from 'zod';

const tenantName = z
  .string()
  .trim()
  .min(1, 'Tenant name is required')
  .max(100, 'Tenant name must be at most 100 characters');

// Optional host name, e.g. 'greenline.com.bd': no scheme, path or spaces. Blank means none.
const tenantDomain = z
  .string()
  .trim()
  .toLowerCase()
  .max(255, 'Domain must be at most 255 characters')
  .regex(
    /^(?=.{1,255}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/,
    'Enter a domain like example.com (no http:// or path)',
  )
  .or(z.literal(''))
  .nullable()
  .optional();

// Product type id(s) of a tenant (e.g. BUS): one id or a list. Saved as
// tenant_product_type rows.
const tenantProductTypeIds = z
  .union([z.number().int().min(1), z.array(z.number().int().min(1)).max(50)])
  .optional();

export const createTenantSchema = z.object({
  id: z.number().nullable().optional(),
  plan_id: z.number().int().min(1, 'Plan ID is required'),
  name: tenantName,
  domain: tenantDomain,
  tenant_product_type_id: tenantProductTypeIds,
});

export type CreateTenantType = z.infer<typeof createTenantSchema>;

export const tenantListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  sort: z.string().optional().default('created_at:desc'),
  status: z.string().optional(),
  // Matches name or domain (case-insensitive, partial).
  search: z.string().trim().max(100).optional(),
});

export type TenantListQueryType = z.infer<typeof tenantListQuerySchema>;

export const updateTenantSchema = z.object({
  plan_id: z.number().int().min(1, 'Plan ID is required'),
  name: tenantName,
  status_id: z.number().int().min(1, 'Status is required'),
  payment_model_id: z.number().int().min(1, 'Payment model is required'),
  domain: tenantDomain,
  // The full selection: listed types are enabled, all others disabled ([]
  // disables every one). Omit to leave them unchanged.
  tenant_product_type_id: tenantProductTypeIds,
  // The version the editor loaded; a different stored version means someone else saved first.
  version: z.number().int().min(1).optional(),
});

export type UpdateTenantType = z.infer<typeof updateTenantSchema>;
export type UpdateTenantSchema = UpdateTenantType;

export const createBranchSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Branch name is required')
    .max(100, 'Branch name must be at most 100 characters'),
  city_id: z.coerce
    .number({ error: 'Branch city is required' })
    .int()
    .positive('Branch city is required'),
  address: z.string().trim().nullable().optional(),
  phone: z
    .string()
    .trim()
    .max(15, 'Phone must be at most 15 characters')
    .nullable()
    .optional(),
});

export type CreateBranchType = z.infer<typeof createBranchSchema>;

export const branchListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional().default('id:desc'),
  search: z.string().trim().optional(),
  city_id: z.coerce.number().int().positive().optional(),
});

export type BranchListQueryType = z.infer<typeof branchListQuerySchema>;

export const createAgentSchema = z.object({
  id: z.coerce.number().int().positive().nullable().optional(),
  branch_id: z.coerce.number().int().positive().nullable().optional(),
  name: z
    .string()
    .trim()
    .min(1, 'Agent name is required')
    .max(100, 'Agent name must be at most 100 characters'),
  phone: z
    .string()
    .trim()
    .max(30, 'Phone must be at most 30 characters')
    .nullable()
    .optional(),
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .max(100, 'Email must be at most 100 characters')
    .nullable()
    .optional(),
  credit_limit: z.coerce
    .number()
    .int()
    .min(0, 'Credit limit must be non-negative')
    .default(0),
  current_balance: z.coerce
    .number()
    .int()
    .min(0, 'Current balance must be non-negative')
    .default(0),
  commission_rate: z.coerce
    .number()
    .min(0, 'Commission rate must be non-negative')
    .max(100, 'Commission rate must be at most 100')
    .default(0),
  status_id: z.coerce.number().int().positive().optional(),
});

export type CreateAgentType = z.infer<typeof createAgentSchema>;

export const agentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional().default('id:desc'),
  search: z.string().trim().optional(),
  branch_id: z.coerce.number().int().positive().optional(),
  status: z.string().trim().optional(),
});

export type AgentListQueryType = z.infer<typeof agentListQuerySchema>;
