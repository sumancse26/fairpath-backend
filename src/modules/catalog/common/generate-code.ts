/** Slug of `name` (e.g. "Dhaka Express" -> DHAKA-EXPRESS), at most 40 chars. */
export function codeBase(name: string, fallback: string): string {
  return (
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || fallback
  );
}

/** `base` if free, else `base-2`, `base-3`... given the codes already taken. */
export function uniqueCode(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    return base;
  }
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}
