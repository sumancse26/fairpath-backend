import { z } from 'zod';

export const APPROVAL_ACTION_TYPES = [
  'REFUND_OVER_LIMIT',
  'FARE_CHANGE',
  'LAYOUT_PUBLISH',
  'RULE_CHANGE',
  'ALLOCATION_CHANGE_NEAR_DEPARTURE',
  'PAYOUT_APPROVAL',
  'AGENT_CREDIT_LIMIT_CHANGE',
  'KYC_OVERRIDE',
] as const;

export const createApprovalRequestSchema = z.object({
  action_type: z.enum(APPROVAL_ACTION_TYPES),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export type CreateApprovalRequestType = z.infer<
  typeof createApprovalRequestSchema
>;

export const rejectApprovalRequestSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type RejectApprovalRequestType = z.infer<
  typeof rejectApprovalRequestSchema
>;

export const approvalRequestListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional().default('id:desc'),
  status: z.string().trim().optional(),
  action_type: z.string().trim().optional(),
});

export type ApprovalRequestListQueryType = z.infer<
  typeof approvalRequestListQuerySchema
>;
