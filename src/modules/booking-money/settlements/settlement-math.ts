/** Pure settlement arithmetic; amounts are minor units. */

export interface CycleTotals {
  /** Ticket revenue credited by captured payments in the cycle. */
  revenue: number;
  /** Promo discounts given in the cycle (the tenant bears them). */
  promo: number;
  /** Revenue reversed by refunds in the cycle. */
  refunds: number;
}

export interface SettlementAmounts {
  gross_sales: number;
  commission_fee: number;
  refund_deductions: number;
  payout_amount: number;
}

/**
 * gross = revenue - promo; commission is a percentage of gross (rounded down,
 * none on a negative gross); payout = gross - commission - refunds.
 *
 * Nothing is clamped, so `promo + commission + payout` always equals
 * `revenue - refunds` and the approval ledger balances. A cycle whose payout
 * or gross comes out negative is refused (see `settlementProblem`).
 */
export function settlementAmounts(
  totals: CycleTotals,
  commissionPercent: number,
): SettlementAmounts {
  const gross = totals.revenue - totals.promo;
  const commission =
    gross > 0 ? Math.floor((gross * Math.max(0, commissionPercent)) / 100) : 0;
  return {
    gross_sales: gross,
    commission_fee: commission,
    refund_deductions: totals.refunds,
    payout_amount: gross - commission - totals.refunds,
  };
}

/** Why the amounts cannot be settled as a payout, or null when they can. */
export function settlementProblem(a: SettlementAmounts): string | null {
  if (a.gross_sales < 0) {
    return 'Promo given in this cycle exceeds its ticket revenue';
  }
  if (a.payout_amount < 0) {
    return 'Refunds in this cycle exceed what is owed to the tenant; nothing can be paid out';
  }
  return null;
}

/** Whether two inclusive date ranges (ISO dates) share a day. */
export function cyclesOverlap(
  a: { start: string; end: string },
  b: { start: string; end: string },
): boolean {
  return a.start <= b.end && b.start <= a.end;
}

/**
 * Whether a cycle ending on `cycleEnd` (ISO date) is over in the operating
 * time zone, so no more entries can be posted into it.
 */
export function cycleClosed(
  cycleEnd: string,
  now: Date,
  offsetMinutes: number,
): boolean {
  const today = new Date(now.getTime() + offsetMinutes * 60_000)
    .toISOString()
    .slice(0, 10);
  return cycleEnd < today;
}
