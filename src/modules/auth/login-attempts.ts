/**
 * Failed sign-ins per (email, IP), in memory. Keyed by both so one attacker
 * cannot lock the owner out, and counted for unknown emails too so a lockout
 * says nothing about which accounts exist.
 */
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

export class LoginAttempts {
  private readonly entries = new Map<
    string,
    { failures: number; until: number }
  >();

  isLocked(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.until <= Date.now()) {
      this.entries.delete(key);
      return false;
    }
    return entry.failures >= MAX_FAILURES;
  }

  fail(key: string): void {
    const failures = this.isLocked(key)
      ? MAX_FAILURES
      : (this.entries.get(key)?.failures ?? 0) + 1;
    if (this.entries.size >= MAX_KEYS && !this.entries.has(key)) {
      this.entries.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { failures, until: Date.now() + LOCK_MS });
  }

  clear(key: string): void {
    this.entries.delete(key);
  }
}
