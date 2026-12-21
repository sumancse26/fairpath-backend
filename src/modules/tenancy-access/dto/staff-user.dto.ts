import { z } from 'zod';

export const createStaffUserSchema = z.object({
  id: z.number().nullable().optional(),
  email: z.email().min(5, 'Email is required'),
  // bcrypt only uses the first 72 bytes, so longer input adds no security.
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters')
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= 72,
      'Password is too long (non-English characters take more than one byte)',
    )
    .regex(/[a-z]/, 'Password needs a lowercase letter')
    .regex(/[A-Z]/, 'Password needs an uppercase letter')
    .regex(/\d/, 'Password needs a digit'),
  phone: z.string().min(11, 'Phone is required'),
  full_name: z.string().min(3, 'Name is required'),
  // Optional for platform super admins (platform-level user); required for everyone else (enforced in the service).
  tenant_id: z.number().min(1, 'Tenant is required').nullable().optional(),
  role_id: z.coerce.number().int().min(1, 'Role ID is required'),
  branch_id: z.coerce.number().int().positive().nullable().optional(),
  status: z.number().default(15),
});

export type CreateStaffUserSchema = z.infer<typeof createStaffUserSchema>;

export const staffUserListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  tenant_id: z.coerce.number().int().min(1).optional(),
  status_id: z.coerce.number().int().min(1).optional(),
  status: z.string().trim().optional(),
  // Matches name, email or phone (case-insensitive, partial).
  search: z.string().trim().max(100).optional(),
  sort: z.string().optional().default('created_at:desc'),
});

export type StaffUserListQuerySchema = z.infer<typeof staffUserListQuerySchema>;

const idList = z
  .array(z.coerce.number().int().min(1))
  .max(500)
  .transform((ids) => [...new Set(ids)]);

export const roleListQuerySchema = z.object({
  tenant_id: z.coerce.number().int().min(1).optional(),
  name: z.string().trim().optional(),
});

export type RoleListQuerySchema = z.infer<typeof roleListQuerySchema>;

export const createRoleSchema = z.object({
  name: z.string().trim().min(2, 'Role name is required').max(50),
  tenant_id: z.coerce.number().int().min(1, 'Tenant is required'),
  // New roles start empty unless permissions / menu features are given.
  permission_ids: idList.optional().default([]),
  feature_ids: idList.optional().default([]),
});

export type CreateRoleSchema = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  // When given, these replace the role's current grants.
  permission_ids: idList.optional(),
  feature_ids: idList.optional(),
});

export type UpdateRoleSchema = z.infer<typeof updateRoleSchema>;

export const roleIdParamSchema = z.coerce.number().int().min(1);
