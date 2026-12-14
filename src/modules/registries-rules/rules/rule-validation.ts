import { UnprocessableEntityException } from '@nestjs/common';

function fail(message: string): never {
  throw new UnprocessableEntityException(message);
}

const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Per-rule-type sanity checks on the `action` payload. */
export function assertActionMatchesType(
  ruleType: string,
  action: Record<string, unknown>,
): void {
  if (Object.keys(action).length === 0) {
    fail('action cannot be empty');
  }

  switch (ruleType) {
    case 'FEE': {
      if (action.fee !== 'PERCENT' && action.fee !== 'FLAT') {
        fail('FEE action needs "fee": PERCENT or FLAT');
      }
      if (!isNum(action.value) || action.value < 0) {
        fail('FEE action needs a non-negative numeric "value"');
      }
      if (action.fee === 'PERCENT' && action.value > 100) {
        fail('A PERCENT fee cannot exceed 100');
      }
      break;
    }
    case 'REFUND': {
      const p = action.deduction_percent;
      if (p !== undefined && (!isNum(p) || p < 0 || p > 100)) {
        fail('deduction_percent must be a number from 0 to 100');
      }
      break;
    }
    case 'QUOTA': {
      for (const [k, v] of Object.entries(action)) {
        if (typeof v === 'number' && v < 0) {
          fail(`QUOTA value "${k}" cannot be negative`);
        }
      }
      break;
    }
    default:
      break;
  }
}
