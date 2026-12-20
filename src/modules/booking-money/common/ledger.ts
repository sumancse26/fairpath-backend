/** Pure double-entry rules for Cluster F. Amounts are minor units. */

export interface LedgerLine {
  /** LEDGER_ACCOUNT lookup code. */
  account: string;
  debit: number;
  credit: number;
}

/** The account the money lands in (or leaves from) for a payment method. */
export function assetAccount(methodCode: string): string {
  switch (methodCode) {
    case 'COUNTER_CASH':
      return 'CASH_COUNTER';
    case 'AGENT_CREDIT':
      return 'RECEIVABLE_AGENT';
    case 'IN_APP_WALLET':
      return 'LIABILITY_CUSTOMER_WALLET';
    default:
      return 'RECEIVABLE_GATEWAY';
  }
}

export function assertBalanced(lines: LedgerLine[]): LedgerLine[] {
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  if (debit !== credit || lines.some((l) => l.debit < 0 || l.credit < 0)) {
    throw new Error(
      `Unbalanced ledger entry: debit ${debit}, credit ${credit}`,
    );
  }
  return lines.filter((l) => l.debit > 0 || l.credit > 0);
}

/**
 * A captured payment: the asset takes what was paid, a promo discount is an
 * expense, ticket revenue and tax liability take the items' total.
 */
export function paymentLedger(input: {
  methodCode: string;
  paid: number;
  discount: number;
  itemsTotal: number;
  tax: number;
}): LedgerLine[] {
  const { paid, discount, itemsTotal, tax } = input;
  if (paid + discount !== itemsTotal) {
    throw new Error(
      `Payment ${paid} + discount ${discount} does not match items ${itemsTotal}`,
    );
  }
  return assertBalanced([
    { account: assetAccount(input.methodCode), debit: paid, credit: 0 },
    { account: 'EXPENSE_PROMO', debit: discount, credit: 0 },
    { account: 'REVENUE_TICKET', debit: 0, credit: itemsTotal - tax },
    { account: 'LIABILITY_TAX', debit: 0, credit: tax },
  ]);
}

/** A refund pays back through the asset and reverses revenue and tax. */
export function refundLedger(input: {
  methodCode: string;
  refund: number;
  taxShare: number;
}): LedgerLine[] {
  return assertBalanced([
    {
      account: 'REVENUE_TICKET',
      debit: input.refund - input.taxShare,
      credit: 0,
    },
    { account: 'LIABILITY_TAX', debit: input.taxShare, credit: 0 },
    { account: assetAccount(input.methodCode), debit: 0, credit: input.refund },
  ]);
}

/**
 * Settlement approval clears the cycle's revenue (less refunds) into the
 * promo expense, the platform commission and the tenant payable.
 */
export function settlementLedger(input: {
  revenue: number;
  refunds: number;
  promo: number;
  commission: number;
  payout: number;
}): LedgerLine[] {
  return assertBalanced([
    {
      account: 'REVENUE_TICKET',
      debit: input.revenue - input.refunds,
      credit: 0,
    },
    { account: 'EXPENSE_PROMO', debit: 0, credit: input.promo },
    { account: 'COMMISSION_PLATFORM', debit: 0, credit: input.commission },
    { account: 'PAYABLE_TENANT', debit: 0, credit: input.payout },
  ]);
}
