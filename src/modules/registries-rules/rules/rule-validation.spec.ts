import { describe, expect, it } from 'vitest';
import { assertActionMatchesType as check } from './rule-validation.js';

describe('assertActionMatchesType', () => {
  it('rejects an empty action', () => {
    expect(() => check('PRICE', {})).toThrow();
  });

  it('validates FEE actions', () => {
    expect(() => check('FEE', { fee: 'PERCENT', value: 2.5 })).not.toThrow();
    expect(() => check('FEE', { fee: 'PERCENT', value: 120 })).toThrow();
    expect(() => check('FEE', { fee: 'OTHER', value: 1 })).toThrow();
    expect(() => check('FEE', { fee: 'FLAT', value: -1 })).toThrow();
  });

  it('validates REFUND deduction', () => {
    expect(() => check('REFUND', { deduction_percent: 50 })).not.toThrow();
    expect(() => check('REFUND', { deduction_percent: 101 })).toThrow();
  });
});
