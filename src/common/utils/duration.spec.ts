import { describe, expect, it } from 'vitest';
import { parseDurationMs } from './duration.js';

describe('parseDurationMs', () => {
  it('parses units', () => {
    expect(parseDurationMs('500ms')).toBe(500);
    expect(parseDurationMs('15m')).toBe(15 * 60_000);
    expect(parseDurationMs('7d')).toBe(7 * 86_400_000);
    expect(parseDurationMs(' 1w ')).toBe(604_800_000);
  });

  it('accepts plain milliseconds', () => {
    expect(parseDurationMs(1000)).toBe(1000);
  });

  it('rejects invalid values', () => {
    expect(() => parseDurationMs('soon')).toThrow(TypeError);
    expect(() => parseDurationMs('15')).toThrow(TypeError);
    expect(() => parseDurationMs(-1)).toThrow(TypeError);
  });
});
