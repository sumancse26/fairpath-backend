import { z } from 'zod';
import { pageQuery } from '../../registries-rules/dto/registry.dto.js';

// Lookup values are exchanged as `lookup_dtl` ids (from GET /lookups), never as
// codes. The services check each id belongs to the right lookup group.

export const idPathSchema = z.coerce.number().int().positive();

const idParam = z.coerce.number().int().positive().optional();
const positiveId = z.number().int().positive();
const isoDate = z.iso.date();
const jsonObject = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 4096, 'must be at most 4 KB');

// ------------------------------------------------------------------ members

export const crewListQuerySchema = z.object({
  ...pageQuery,
  /** CREW_ROLE id the person holds. */
  role_id: idParam,
  status_id: idParam,
  employment_type_id: idParam,
  branch_id: idParam,
  /** Matches part of the name or phone. */
  q: z.string().trim().min(1).max(100).optional(),
});
export type CrewListQuery = z.infer<typeof crewListQuerySchema>;

export const crewRoleAssignmentSchema = z.object({
  /** CREW_ROLE lookup id. */
  crew_role_id: positiveId,
  is_primary: z.boolean().default(false),
  notes: z.string().trim().max(500).optional(),
});

/** id and tenant_id may be present (a response can be posted back) and are ignored. */
export const createCrewSchema = z.object({
  staff_user_id: positiveId.optional(),
  branch_id: positiveId.optional(),
  first_name: z.string().trim().min(1).max(50),
  last_name: z.string().trim().min(1).max(50),
  /** E.164, e.g. +8801722334455. */
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{7,14}$/, 'must be in E.164 format, e.g. +8801722334455'),
  emergency_contact: z.string().trim().max(50).optional(),
  /** EMPLOYMENT_TYPE lookup id. */
  employment_type_id: positiveId,
  /** CREW_STATUS lookup id. */
  status_id: positiveId,
  hire_date: isoDate.optional(),
  address: z.string().trim().max(500).optional(),
  attributes: jsonObject.default({}),
  /** What the person can do on a trip; exactly one may be primary. */
  roles: z
    .array(crewRoleAssignmentSchema)
    .max(10)
    .default([])
    .superRefine((roles, ctx) => {
      const ids = roles.map((r) => r.crew_role_id);
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'crew_role_id must be unique',
        });
      }
      if (roles.filter((r) => r.is_primary).length > 1) {
        ctx.addIssue({
          code: 'custom',
          message: 'only one role can be primary',
        });
      }
    }),
});
export type CreateCrewDto = z.infer<typeof createCrewSchema>;

// --------------------------------------------------------------- documents

export const documentListQuerySchema = z.object({
  ...pageQuery,
  doc_type_id: idParam,
  is_verified: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type DocumentListQuery = z.infer<typeof documentListQuerySchema>;

export const createDocumentSchema = z
  .object({
    /** CREW_DOC_TYPE lookup id. */
    doc_type_id: positiveId,
    /** Plain number; stored encrypted and never returned. */
    document_number: z.string().trim().min(3).max(60).optional(),
    issue_date: isoDate.optional(),
    expiry_date: isoDate,
    issuing_authority: z.string().trim().max(100).optional(),
    is_verified: z.boolean().default(false),
    verification_metadata: jsonObject.optional(),
  })
  .refine((d) => !d.issue_date || d.issue_date <= d.expiry_date, {
    message: 'expiry_date must not be before issue_date',
    path: ['expiry_date'],
  });
export type CreateDocumentDto = z.infer<typeof createDocumentSchema>;

// ------------------------------------------------------------------- leaves

export const leaveListQuerySchema = z.object({
  ...pageQuery,
  leave_type_id: idParam,
  status_id: idParam,
  /** Leaves that overlap this date range. */
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type LeaveListQuery = z.infer<typeof leaveListQuerySchema>;

export const createLeaveSchema = z
  .object({
    /** LEAVE_TYPE lookup id. */
    leave_type_id: positiveId,
    start_date: isoDate,
    end_date: isoDate,
    /** LEAVE_STATUS lookup id: pending (default) or approved. */
    status_id: positiveId.optional(),
  })
  .refine((d) => d.start_date <= d.end_date, {
    message: 'end_date must not be before start_date',
    path: ['end_date'],
  });
export type CreateLeaveDto = z.infer<typeof createLeaveSchema>;

// ------------------------------------------------------------------- roster

export const rosterListQuerySchema = z.object({
  ...pageQuery,
  duty_status_id: idParam,
  crew_role_id: idParam,
});
export type RosterListQuery = z.infer<typeof rosterListQuerySchema>;

export const assignCrewSchema = z.object({
  crew_member_id: positiveId,
  /** CREW_ROLE lookup id. */
  crew_role_id: positiveId,
  notes: z.string().trim().max(500).optional(),
});
export type AssignCrewDto = z.infer<typeof assignCrewSchema>;

export const replaceCrewSchema = z.object({
  new_crew_member_id: positiveId,
  reason: z.string().trim().min(3).max(500).optional(),
});
export type ReplaceCrewDto = z.infer<typeof replaceCrewSchema>;
