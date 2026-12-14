import { z } from 'zod';

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().trim().optional(),
};

const boolParam = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

const codeParam = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{0,49}$/, 'must be an UPPER_SNAKE code')
  .optional();

export const productTypeListQuerySchema = z.object({
  ...pageQuery,
  is_active: boolParam,
  inventory_model: codeParam,
});
export type ProductTypeListQuery = z.infer<typeof productTypeListQuerySchema>;


export const currencyListQuerySchema = z.object({
  ...pageQuery,
  q: z.string().trim().max(10).optional(),
});
export type CurrencyListQuery = z.infer<typeof currencyListQuerySchema>;

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO-4217 code')
  .optional();

export const exchangeRateListQuerySchema = z.object({
  ...pageQuery,
  from_code: currencyCode,
  to_code: currencyCode,
  /** Only the newest rate per currency pair that is effective now. */
  current_only: boolParam,
});
export type ExchangeRateListQuery = z.infer<typeof exchangeRateListQuerySchema>;
