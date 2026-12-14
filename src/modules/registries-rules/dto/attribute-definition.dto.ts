import { z } from 'zod';
import { pageQuery } from './registry.dto.js';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{0,49}$/, 'must be an UPPER_SNAKE lookup code');

export const attributeDefinitionListQuerySchema = z.object({
  ...pageQuery,
  entity_type: code.optional(),
  product_type_id: z.coerce.number().int().positive().optional(),
  is_active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type AttributeDefinitionListQuery = z.infer<
  typeof attributeDefinitionListQuerySchema
>;

export const createAttributeDefinitionSchema = z.object({
  product_type_id: z.number().int().positive().nullish(),
  entity_type: code,
  key: z
    .string()
    .trim()
    .regex(
      /^[a-z][a-z0-9_]{0,99}$/,
      'must be lower_snake_case, start with a letter, max 100 chars',
    ),
  data_type: code,
  validation: z.record(z.string(), z.unknown()).nullish(),
  is_required: z.boolean().default(false),
  is_searchable: z.boolean().default(false),
  is_encrypted: z.boolean().default(false),
  visibility: code.default('PUBLIC'),
  is_active: z.boolean().default(true),
});
export type CreateAttributeDefinitionDto = z.infer<
  typeof createAttributeDefinitionSchema
>;
