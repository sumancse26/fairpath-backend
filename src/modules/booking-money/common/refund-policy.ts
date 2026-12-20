/** Pure refund-slab logic over REFUND rules (condition/action JSON). */

export interface RefundRule {
  id: bigint;
  tenantId: bigint | null;
  productTypeId: bigint | null;
  priority: number;
  condition: unknown;
  action: unknown;
}

const OPS = ['gt', 'gte', 'lt', 'lte', 'eq'] as const;

/** Whether every comparison in `condition` holds for `ctx`. Unknown keys never match. */
export function matchesCondition(
  condition: unknown,
  ctx: Record<string, number>,
): boolean {
  if (condition === null || condition === undefined) {
    return true;
  }
  if (typeof condition !== 'object') {
    return false;
  }
  for (const [key, spec] of Object.entries(condition)) {
    const value = ctx[key];
    if (value === undefined || typeof spec !== 'object' || spec === null) {
      return false;
    }
    for (const [op, limit] of Object.entries(spec)) {
      if (
        typeof limit !== 'number' ||
        !(OPS as readonly string[]).includes(op)
      ) {
        return false;
      }
      const ok =
        (op === 'gt' && value > limit) ||
        (op === 'gte' && value >= limit) ||
        (op === 'lt' && value < limit) ||
        (op === 'lte' && value <= limit) ||
        (op === 'eq' && value === limit);
      if (!ok) {
        return false;
      }
    }
  }
  return true;
}

/**
 * The matching rule that wins: a tenant rule beats a platform rule, a
 * product-type rule beats a generic one, then the lowest priority number.
 */
export function pickRefundRule(
  rules: RefundRule[],
  ctx: Record<string, number>,
  tenantId: bigint,
  productTypeId: bigint,
): RefundRule | null {
  const rank = (r: RefundRule) =>
    (r.tenantId === tenantId ? 0 : 2) +
    (r.productTypeId === productTypeId ? 0 : 1);
  const matching = rules
    .filter(
      (r) =>
        (r.tenantId === null || r.tenantId === tenantId) &&
        (r.productTypeId === null || r.productTypeId === productTypeId) &&
        matchesCondition(r.condition, ctx),
    )
    .sort((a, b) => rank(a) - rank(b) || a.priority - b.priority);
  return matching[0] ?? null;
}

/** Deduction of a rule; no rule means a full refund. */
export function deductionOf(rule: RefundRule | null): {
  percent: number;
  nonRefundable: boolean;
} {
  const action = (rule?.action ?? {}) as Record<string, unknown>;
  const raw = Number(action.deduction_percent ?? 0);
  const percent = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
  const nonRefundable = action.non_refundable === true;
  return { percent: nonRefundable ? 100 : percent, nonRefundable };
}

/** What the customer paid for one item: its total less its share of the discount. */
export function itemPaid(
  itemTotal: number,
  cartTotal: number,
  discount: number,
): number {
  if (cartTotal <= 0 || discount <= 0) {
    return itemTotal;
  }
  return itemTotal - Math.floor((discount * itemTotal) / cartTotal);
}

/** The refund of an amount paid after a deduction percentage, rounded down. */
export function refundOf(paid: number, deductionPercent: number): number {
  return Math.max(
    0,
    Math.floor(
      (paid * (100 - Math.min(100, Math.max(0, deductionPercent)))) / 100,
    ),
  );
}
