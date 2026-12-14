import { z } from 'zod';
import { pageQuery } from './registry.dto.js';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{0,49}$/, 'must be an UPPER_SNAKE lookup code');

export const ruleListQuerySchema = z.object({
  ...pageQuery,
  rule_type: code.optional(),
  scope_type: code.optional(),
  product_type_id: z.coerce.number().int().positive().optional(),
  /** Defaults to active rules only; `false` lists superseded versions. */
  is_active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(true),
});
export type RuleListQuery = z.infer<typeof ruleListQuerySchema>;

const jsonObject = z.record(z.string(), z.unknown());
const instant = z.iso.datetime({ offset: true });

export const createRuleSchema = z.object({
  product_type_id: z.number().int().positive().nullish(),
  rule_type: code,
  scope_type: code,
  /** 0 / omitted for PLATFORM scope; the scoped record's id otherwise. */
  scope_id: z.number().int().min(0).default(0),
  priority: z.number().int().min(0).max(100_000),
  condition: jsonObject.default({}),
  action: jsonObject,
  valid_from: instant.nullish(),
  valid_to: instant.nullish(),
  is_active: z.boolean().default(true),
});
export type CreateRuleDto = z.infer<typeof createRuleSchema>;
