import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, matchTotp, totpCode } from './totp.js';

// RFC 6238 appendix B, SHA-1, last six digits of the published values.
const secret = Buffer.from('12345678901234567890');

describe('TOTP', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC vector at %i s', (seconds, code) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(code);
  });

  it('accepts one step of clock drift and no more', () => {
    const text = base32Encode(secret);
    expect(base32Decode(text)).toEqual(secret);
    expect(matchTotp(text, '287082', 59_000)).toBe(1);
    expect(matchTotp(text, '287082', 89_000)).toBe(1);
    expect(matchTotp(text, '287082', 125_000)).toBeNull();
  });
});
