import { describe, expect, it } from 'vitest';
import {
  deductionOf,
  itemPaid,
  matchesCondition,
  pickRefundRule,
  refundOf,
  type RefundRule,
} from './refund-policy.js';

const rule = (
  id: number,
  priority: number,
  condition: unknown,
  action: unknown,
  tenantId: number | null = null,
  productTypeId: number | null = null,
): RefundRule => ({
  id: BigInt(id),
  priority,
  condition,
  action,
  tenantId: tenantId === null ? null : BigInt(tenantId),
  productTypeId: productTypeId === null ? null : BigInt(productTypeId),
});

const SLABS = [
  rule(
    1,
    10,
    { hours_before_departure: { gte: 72 } },
    { deduction_percent: 10 },
  ),
  rule(
    2,
    20,
    { hours_before_departure: { gte: 24, lt: 72 } },
    { deduction_percent: 25 },
  ),
  rule(
    3,
    30,
    { hours_before_departure: { gte: 6, lt: 24 } },
    { deduction_percent: 50 },
  ),
  rule(
    4,
    40,
    { hours_before_departure: { lt: 6 } },
    { deduction_percent: 100 },
  ),
];

describe('matchesCondition', () => {
  it('checks every bound and rejects unknown keys', () => {
    const c = { hours_before_departure: { gte: 24, lt: 72 } };
    expect(matchesCondition(c, { hours_before_departure: 24 })).toBe(true);
    expect(matchesCondition(c, { hours_before_departure: 72 })).toBe(false);
    expect(
      matchesCondition({ other: { gte: 1 } }, { hours_before_departure: 5 }),
    ).toBe(false);
    expect(matchesCondition(null, {})).toBe(true);
  });
});

describe('pickRefundRule', () => {
  const pick = (hours: number, rules = SLABS) =>
    pickRefundRule(rules, { hours_before_departure: hours }, 1n, 7n);

  it('selects the slab for the time left', () => {
    expect(pick(100)?.id).toBe(1n);
    expect(pick(48)?.id).toBe(2n);
    expect(pick(10)?.id).toBe(3n);
    expect(pick(2)?.id).toBe(4n);
    expect(pick(-1)?.id).toBe(4n);
  });

  it('prefers a product-type rule, and a tenant rule over both', () => {
    const flight = rule(
      5,
      50,
      { hours_before_departure: { lt: 3 } },
      { non_refundable: true },
      null,
      7,
    );
    expect(pick(2, [...SLABS, flight])?.id).toBe(5n);
    const tenant = rule(
      6,
      99,
      { hours_before_departure: { lt: 3 } },
      { deduction_percent: 20 },
      1,
      null,
    );
    expect(pick(2, [...SLABS, flight, tenant])?.id).toBe(6n);
  });

  it('ignores other tenants and product types', () => {
    const other = rule(8, 1, null, { deduction_percent: 0 }, 2, null);
    const wrongType = rule(9, 1, null, { deduction_percent: 0 }, null, 9);
    expect(pick(2, [other, wrongType])).toBeNull();
  });
});

describe('amounts', () => {
  it('turns a rule into a deduction, full refund when none', () => {
    expect(deductionOf(null)).toEqual({ percent: 0, nonRefundable: false });
    expect(deductionOf(SLABS[1]!)).toEqual({
      percent: 25,
      nonRefundable: false,
    });
    expect(deductionOf(rule(5, 1, null, { non_refundable: true }))).toEqual({
      percent: 100,
      nonRefundable: true,
    });
  });

  it('rounds the refund down and clamps the percentage', () => {
    expect(refundOf(1999, 10)).toBe(1799);
    expect(refundOf(1000, 100)).toBe(0);
    expect(refundOf(1000, 150)).toBe(0);
    expect(refundOf(1000, -5)).toBe(1000);
  });

  it('shares the discount across items by value', () => {
    expect(itemPaid(1000, 3000, 300)).toBe(900);
    expect(itemPaid(1000, 3000, 0)).toBe(1000);
  });
});
