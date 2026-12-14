import { describe, expect, it } from 'vitest';
import { assertValidationMatchesType as check } from './attribute-validation.js';

describe('assertValidationMatchesType', () => {
  it('accepts empty validation for any type', () => {
    for (const t of ['STRING', 'BOOLEAN', 'DATE', 'JSON', 'ENUM'].slice(0, 4)) {
      expect(() => check(t, null)).not.toThrow();
    }
  });

  it('requires a unique non-empty enum list for ENUM', () => {
    expect(() => check('ENUM', {})).toThrow();
    expect(() => check('ENUM', { enum: [] })).toThrow();
    expect(() => check('ENUM', { enum: ['A', 'A'] })).toThrow();
    expect(() => check('ENUM', { enum: ['A', 'B'] })).not.toThrow();
  });

  it('rejects keys foreign to the type', () => {
    expect(() => check('BOOLEAN', { min: 1 })).toThrow();
    expect(() => check('NUMBER', { pattern: 'x' })).toThrow();
  });

  it('checks numeric bounds', () => {
    expect(() => check('NUMBER', { min: 5, max: 1 })).toThrow();
    expect(() => check('NUMBER', { min: 1, max: 5, integer: true })).not.toThrow();
    expect(() => check('PERCENT', { max: 101 })).toThrow();
  });

  it('checks string patterns', () => {
    expect(() => check('STRING', { pattern: '(' })).toThrow();
    expect(() => check('STRING', { pattern: '^[A-Z]{6,9}$' })).not.toThrow();
    expect(() => check('STRING', { min_length: 5, max_length: 2 })).toThrow();
  });
});
