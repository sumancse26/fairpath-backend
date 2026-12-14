import { UnprocessableEntityException } from '@nestjs/common';

const NUMERIC = new Set(['NUMBER', 'INTEGER', 'PERCENT']);

const ALLOWED_KEYS: Record<string, string[]> = {
  STRING: ['pattern', 'length', 'min_length', 'max_length'],
  ENUM: ['enum'],
  NUMBER: ['min', 'max', 'integer'],
  INTEGER: ['min', 'max'],
  PERCENT: ['min', 'max'],
  BOOLEAN: [],
  DATE: [],
  JSON: [],
};

function fail(message: string): never {
  throw new UnprocessableEntityException(`Invalid validation: ${message}`);
}

/**
 * Checks that the `validation` JSON only uses constraints that make sense for
 * `dataType`, so a stored definition can always be enforced on writes.
 */
export function assertValidationMatchesType(
  dataType: string,
  validation: Record<string, unknown> | null | undefined,
): void {
  const v = validation ?? {};
  const allowed = ALLOWED_KEYS[dataType];
  if (!allowed) {
    fail(`unsupported data type ${dataType}`);
  }
  const unknown = Object.keys(v).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    fail(
      `${unknown.join(', ')} not allowed for ${dataType}` +
        (allowed.length ? ` (allowed: ${allowed.join(', ')})` : ''),
    );
  }

  if (dataType === 'ENUM') {
    const list = v.enum;
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.some((x) => typeof x !== 'string' || x.length === 0) ||
      new Set(list).size !== list.length
    ) {
      fail('ENUM needs "enum": a non-empty array of unique strings');
    }
  }

  if (NUMERIC.has(dataType)) {
    for (const k of ['min', 'max'] as const) {
      if (k in v && (typeof v[k] !== 'number' || !Number.isFinite(v[k]))) {
        fail(`${k} must be a number`);
      }
    }
    if ('integer' in v && typeof v.integer !== 'boolean') {
      fail('integer must be a boolean');
    }
    const { min, max } = v as { min?: number; max?: number };
    if (min !== undefined && max !== undefined && min > max) {
      fail('min cannot exceed max');
    }
    if (dataType === 'PERCENT') {
      if ((min !== undefined && min < 0) || (max !== undefined && max > 100)) {
        fail('PERCENT bounds must stay within 0-100');
      }
    }
  }

  if (dataType === 'STRING') {
    if ('pattern' in v) {
      if (typeof v.pattern !== 'string') {
        fail('pattern must be a string');
      }
      try {
        new RegExp(v.pattern);
      } catch {
        fail('pattern is not a valid regular expression');
      }
    }
    for (const k of ['length', 'min_length', 'max_length'] as const) {
      if (k in v && (!Number.isInteger(v[k]) || (v[k] as number) < 0)) {
        fail(`${k} must be a non-negative integer`);
      }
    }
    const { min_length: lo, max_length: hi } = v as {
      min_length?: number;
      max_length?: number;
    };
    if (lo !== undefined && hi !== undefined && lo > hi) {
      fail('min_length cannot exceed max_length');
    }
  }
}
