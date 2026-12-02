import { BadRequestException } from '@nestjs/common';

/** Largest value of a Postgres BIGINT; ids beyond it would fail in the database as a 500. */
const MAX_BIGINT_ID = 9_223_372_036_854_775_807n;

/**
 * Parses an id sent as text (a header or path segment). `undefined` when the
 * value is absent or blank; a 400 naming `field` when it is not a positive
 * integer that fits a BIGINT.
 */
export function parseIdHeader(
  value: string | undefined,
  field: string,
): bigint | undefined {
  const raw = value?.trim();
  if (!raw) {
    return undefined;
  }
  if (!/^[1-9]\d{0,18}$/.test(raw) || BigInt(raw) > MAX_BIGINT_ID) {
    throw new BadRequestException(`${field} must be a positive integer`);
  }
  return BigInt(raw);
}
