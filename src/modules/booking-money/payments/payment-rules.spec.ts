import { describe, expect, it } from 'vitest';
import { tripSellable, webhookAction } from './payment-rules.js';

describe('webhookAction', () => {
  it('captures a success for an open payment', () => {
    expect(webhookAction('INITIATED', 'SUCCESS')).toBe('CAPTURE');
    expect(webhookAction('PENDING', 'SUCCESS')).toBe('CAPTURE');
  });

  it('still records money taken on a cancelled or failed checkout', () => {
    expect(webhookAction('CANCELLED', 'SUCCESS')).toBe('CAPTURE');
    expect(webhookAction('FAILED', 'SUCCESS')).toBe('CAPTURE');
  });

  it('ignores repeats for a payment already settled', () => {
    for (const s of ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']) {
      expect(webhookAction(s, 'SUCCESS')).toBe('IGNORE');
      expect(webhookAction(s, 'FAILED')).toBe('IGNORE');
    }
  });

  it('fails only a payment that is still open', () => {
    expect(webhookAction('INITIATED', 'FAILED')).toBe('FAIL');
    expect(webhookAction('CANCELLED', 'FAILED')).toBe('IGNORE');
    expect(webhookAction('FAILED', 'FAILED')).toBe('IGNORE');
  });
});

describe('tripSellable', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  it('needs an OPEN trip that has not departed', () => {
    expect(tripSellable('OPEN', new Date('2026-12-20T11:00:00Z'), now)).toBe(
      true,
    );
    expect(tripSellable('OPEN', new Date('2026-12-20T09:00:00Z'), now)).toBe(
      false,
    );
    expect(tripSellable('OPEN', now, now)).toBe(false);
    expect(tripSellable('OPEN', null, now)).toBe(true);
    for (const s of ['CLOSED', 'BOARDING', 'CANCELLED', 'DEPARTED']) {
      expect(tripSellable(s, new Date('2026-12-21T00:00:00Z'), now)).toBe(
        false,
      );
    }
  });
});
