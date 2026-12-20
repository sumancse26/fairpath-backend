import { describe, expect, it } from 'vitest';
import { settlementLedger } from '../common/ledger.js';
import {
  cycleClosed,
  cyclesOverlap,
  settlementAmounts,
  settlementProblem,
} from './settlement-math.js';

describe('settlementAmounts', () => {
  it('matches the documented 5% example', () => {
    expect(
      settlementAmounts(
        { revenue: 125_000_000, promo: 0, refunds: 3_500_000 },
        5,
      ),
    ).toEqual({
      gross_sales: 125_000_000,
      commission_fee: 6_250_000,
      refund_deductions: 3_500_000,
      payout_amount: 115_250_000,
    });
  });

  it('takes promo off gross and rounds commission down', () => {
    const r = settlementAmounts({ revenue: 10_001, promo: 1, refunds: 0 }, 5);
    expect(r.gross_sales).toBe(10_000);
    expect(r.commission_fee).toBe(500);
    expect(r.payout_amount).toBe(9_500);
  });

  it('reports a negative payout instead of hiding it, so it can be refused', () => {
    const r = settlementAmounts({ revenue: 100, promo: 0, refunds: 500 }, 5);
    expect(r.payout_amount).toBe(-405);
    expect(settlementProblem(r)).toMatch(/Refunds/);
    expect(
      settlementProblem(
        settlementAmounts({ revenue: 100, promo: 300, refunds: 0 }, 5),
      ),
    ).toMatch(/Promo/);
    expect(
      settlementProblem(
        settlementAmounts({ revenue: 1000, promo: 0, refunds: 0 }, 5),
      ),
    ).toBeNull();
  });

  it('always gives amounts the approval ledger can balance', () => {
    for (const t of [
      { revenue: 10_001, promo: 1, refunds: 0 },
      { revenue: 999, promo: 333, refunds: 7 },
      { revenue: 125_000_000, promo: 0, refunds: 3_500_000 },
    ]) {
      const a = settlementAmounts(t, 7);
      expect(() =>
        settlementLedger({
          ...t,
          commission: a.commission_fee,
          payout: a.payout_amount,
        }),
      ).not.toThrow();
    }
  });
});

describe('cyclesOverlap', () => {
  const a = { start: '2026-11-01', end: '2026-11-07' };
  it('detects shared days, including touching ends', () => {
    expect(cyclesOverlap(a, { start: '2026-11-07', end: '2026-11-14' })).toBe(
      true,
    );
    expect(cyclesOverlap(a, { start: '2026-11-08', end: '2026-11-14' })).toBe(
      false,
    );
    expect(cyclesOverlap(a, { start: '2026-10-25', end: '2026-11-01' })).toBe(
      true,
    );
  });
});

describe('cycleClosed', () => {
  // 2026-12-20 20:00 UTC is already 2026-12-21 in UTC+06:00.
  const now = new Date('2026-12-20T20:00:00Z');
  it('needs the cycle to end before today in the operating time zone', () => {
    expect(cycleClosed('2026-12-19', now, 360)).toBe(true);
    expect(cycleClosed('2026-12-20', now, 360)).toBe(true);
    expect(cycleClosed('2026-12-21', now, 360)).toBe(false);
    expect(cycleClosed('2026-12-20', now, 0)).toBe(false);
  });
});
