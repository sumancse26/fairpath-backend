import { describe, expect, it } from 'vitest';
import {
  assertBalanced,
  assetAccount,
  paymentLedger,
  refundLedger,
  settlementLedger,
} from './ledger.js';

const sum = (lines: { debit: number; credit: number }[]) => [
  lines.reduce((s, l) => s + l.debit, 0),
  lines.reduce((s, l) => s + l.credit, 0),
];

describe('ledger', () => {
  it('maps methods to asset accounts', () => {
    expect(assetAccount('BKASH')).toBe('RECEIVABLE_GATEWAY');
    expect(assetAccount('COUNTER_CASH')).toBe('CASH_COUNTER');
    expect(assetAccount('IN_APP_WALLET')).toBe('LIABILITY_CUSTOMER_WALLET');
  });

  it('balances a payment with a discount and tax', () => {
    const lines = paymentLedger({
      methodCode: 'BKASH',
      paid: 17000,
      discount: 1000,
      itemsTotal: 18000,
      tax: 800,
    });
    const [d, c] = sum(lines);
    expect(d).toBe(18000);
    expect(c).toBe(18000);
    expect(lines.find((l) => l.account === 'REVENUE_TICKET')?.credit).toBe(
      17200,
    );
  });

  it('drops zero lines and rejects a payment that does not add up', () => {
    const lines = paymentLedger({
      methodCode: 'COUNTER_CASH',
      paid: 500,
      discount: 0,
      itemsTotal: 500,
      tax: 0,
    });
    expect(lines.map((l) => l.account)).toEqual([
      'CASH_COUNTER',
      'REVENUE_TICKET',
    ]);
    expect(() =>
      paymentLedger({
        methodCode: 'BKASH',
        paid: 400,
        discount: 0,
        itemsTotal: 500,
        tax: 0,
      }),
    ).toThrow();
  });

  it('balances a refund and a settlement', () => {
    const [rd, rc] = sum(
      refundLedger({ methodCode: 'BKASH', refund: 900, taxShare: 40 }),
    );
    expect(rd).toBe(rc);
    const lines = settlementLedger({
      revenue: 1000,
      refunds: 100,
      promo: 50,
      commission: 45,
      payout: 805,
    });
    const [sd, sc] = sum(lines);
    expect(sd).toBe(900);
    expect(sc).toBe(900);
  });

  it('refuses unbalanced or negative lines', () => {
    expect(() =>
      assertBalanced([{ account: 'X', debit: 5, credit: 0 }]),
    ).toThrow();
    expect(() =>
      assertBalanced([
        { account: 'X', debit: -5, credit: 0 },
        { account: 'Y', debit: 0, credit: -5 },
      ]),
    ).toThrow();
  });
});
