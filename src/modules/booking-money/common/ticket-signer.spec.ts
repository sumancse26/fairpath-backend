import { describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { TicketSigner, type TicketPayload } from './ticket-signer.js';

const payload: TicketPayload = {
  v: 1,
  tn: 'TKT-202611-123456',
  bi: 1,
  tr: 2,
  un: 3,
  bk: 'BK-202611-ABCDE',
};

function signer() {
  const s = new TicketSigner({
    get: () => undefined,
  } as unknown as ConfigService);
  s.onModuleInit();
  return s;
}

describe('TicketSigner', () => {
  it('verifies what it signed and reads the payload back', () => {
    const s = signer();
    const signed = s.sign(payload);
    expect(s.verify(signed.payload, signed.signature)).toBe(true);
    expect(s.open(signed.payload, signed.signature)).toEqual(payload);
  });

  it('rejects a tampered payload or signature', () => {
    const s = signer();
    const signed = s.sign(payload);
    const forged = Buffer.from(
      JSON.stringify({ ...payload, tn: 'TKT-X' }),
    ).toString('base64url');
    expect(s.verify(forged, signed.signature)).toBe(false);
    expect(s.verify(signed.payload, 'AAAA')).toBe(false);
    expect(s.open(forged, signed.signature)).toBeNull();
  });

  it('does not verify with a different key', () => {
    const signed = signer().sign(payload);
    expect(signer().verify(signed.payload, signed.signature)).toBe(false);
  });

  it('refuses to start in production without a key', () => {
    const s = new TicketSigner({
      get: (k: string) => (k === 'NODE_ENV' ? 'production' : undefined),
    } as unknown as ConfigService);
    expect(() => s.onModuleInit()).toThrow();
  });
});
