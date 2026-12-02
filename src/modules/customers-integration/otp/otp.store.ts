import { timingSafeEqual } from 'node:crypto';

export type OtpIssueResult =
  | { ok: true }
  | { ok: false; retryAfterMs: number };

/** `exhausted`: too many wrong guesses, the code is void and a new one is needed. */
export type OtpVerifyResult = 'ok' | 'invalid' | 'expired' | 'exhausted';

export interface OtpIssueOptions {
  /** Hash of the code; the plain code is never stored. */
  codeHash: string;
  ttlMs: number;
  /** At most `maxSends` codes per recipient inside `windowMs`. */
  maxSends: number;
  windowMs: number;
  now?: number;
}

export interface OtpVerifyOptions {
  codeHash: string;
  /** Wrong guesses allowed per code. */
  maxAttempts: number;
  now?: number;
}

/** Where pending one-time codes live. Swap the implementation for Redis/DB to scale out. */
export abstract class OtpStore {
  /** Replaces any pending code for the recipient, unless the send limit is reached. */
  abstract issue(recipient: string, options: OtpIssueOptions): OtpIssueResult;

  /** Checks a code; a correct one is consumed, so it works once. */
  abstract verify(recipient: string, options: OtpVerifyOptions): OtpVerifyResult;

  /** Voids the pending code (e.g. it could not be delivered). The send still counts. */
  abstract revoke(recipient: string): void;
}

interface Entry {
  /** `null` once consumed or voided; the entry stays to keep the send history. */
  codeHash: string | null;
  expiresAt: number;
  /** Failed verification attempts against the current code. */
  attempts: number;
  sends: number[];
}

/** Hashes are hex of equal length; compare without leaking where they differ. */
function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Single-instance store. Fine for dev; use a shared store behind several instances. */
export class InMemoryOtpStore extends OtpStore {
  private readonly entries = new Map<string, Entry>();

  /** Bounds memory when many different addresses are requested at once. */
  constructor(private readonly maxEntries = 100_000) {
    super();
  }

  issue(recipient: string, options: OtpIssueOptions): OtpIssueResult {
    const now = options.now ?? Date.now();
    this.purge(now, options.windowMs);

    const entry = this.entries.get(recipient);
    if (!entry && this.entries.size >= this.maxEntries) {
      // Full of live codes: make new recipients wait for the window to pass.
      return { ok: false, retryAfterMs: options.windowMs };
    }

    const sends = (entry?.sends ?? []).filter(
      (at) => now - at < options.windowMs,
    );
    if (sends.length >= options.maxSends) {
      return { ok: false, retryAfterMs: options.windowMs - (now - sends[0]!) };
    }

    sends.push(now);
    this.entries.set(recipient, {
      codeHash: options.codeHash,
      expiresAt: now + options.ttlMs,
      attempts: 0,
      sends,
    });
    return { ok: true };
  }

  verify(recipient: string, options: OtpVerifyOptions): OtpVerifyResult {
    const now = options.now ?? Date.now();
    const entry = this.entries.get(recipient);
    if (!entry || entry.codeHash === null || entry.expiresAt <= now) {
      return 'expired';
    }

    if (sameHash(entry.codeHash, options.codeHash)) {
      entry.codeHash = null;
      return 'ok';
    }

    entry.attempts += 1;
    if (entry.attempts >= options.maxAttempts) {
      entry.codeHash = null;
      return 'exhausted';
    }
    return 'invalid';
  }

  revoke(recipient: string): void {
    const entry = this.entries.get(recipient);
    if (entry) {
      entry.codeHash = null;
    }
  }

  private purge(now: number, windowMs: number): void {
    for (const [recipient, entry] of this.entries) {
      const lastSend = entry.sends[entry.sends.length - 1] ?? 0;
      if (entry.expiresAt <= now && now - lastSend >= windowMs) {
        this.entries.delete(recipient);
      }
    }
  }
}
