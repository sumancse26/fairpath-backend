const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/**
 * Parses a duration such as `"15m"`, `"7d"` or `"500ms"` into milliseconds.
 * A plain number is taken as milliseconds. Throws on anything else, so a typo
 * in configuration fails at startup and not at the first login.
 */
export function parseDurationMs(value: string | number): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(`Invalid duration: ${value}`);
    }
    return value;
  }

  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/.exec(value.trim());
  if (!match) {
    throw new TypeError(
      `Invalid duration "${value}". Use a value such as "15m" or "7d".`,
    );
  }
  return Math.round(Number(match[1]) * UNIT_MS[match[2]!]!);
}
