import { describe, expect, it, vi } from 'vitest';
import { BookingCancelService } from './booking-cancel.service.js';

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);

const item = (tripStatus = 'OPEN', statusId = 1) => ({
  statusId,
  totalAmount: 1000n,
  trip: {
    productTypeId: 1n,
    departureDate: null,
    status: { code: tripStatus },
    tripStops: [{ scheduledDep: inHours(48) }],
  },
});

function setup(options: {
  status?: string;
  items?: ReturnType<typeof item>[];
  payment?: { id: bigint; amount: bigint } | null;
  refunded?: bigint;
}) {
  const db = {
    booking: {
      findFirst: vi.fn().mockResolvedValue({
        status: { code: options.status ?? 'CONFIRMED' },
        bookingItems: options.items ?? [item(), item()],
        bookingPriceLines: [
          { totalAmount: -200n, componentType: { code: 'DISCOUNT' } },
        ],
      }),
    },
    payment: {
      findFirst: vi
        .fn()
        .mockResolvedValue(
          options.payment === undefined
            ? { id: 1n, amount: 1800n }
            : options.payment,
        ),
    },
    rule: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 1n,
          tenantId: null,
          productTypeId: null,
          priority: 1,
          condition: { hours_before_departure: { gte: 24 } },
          action: { deduction_percent: 10 },
        },
      ]),
    },
    refund: {
      aggregate: vi
        .fn()
        .mockResolvedValue({ _sum: { amount: options.refunded ?? 0n } }),
    },
  };
  const ops = { idOf: vi.fn().mockResolvedValue(1) };
  const service = new BookingCancelService(
    db as never,
    ops as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { db, service };
}

describe('BookingCancelService.preview', () => {
  it('quotes what was paid, less the refund rule deduction', async () => {
    const { service } = setup({});
    // 2000 less a 200 discount is 900 a seat; 10% off leaves 810 each.
    await expect(service.preview(5n, 9n)).resolves.toEqual({
      allowed: true,
      refund_amount: 1620,
    });
  });

  it('never quotes more than is left on the payment', async () => {
    const { service } = setup({ refunded: 1000n });
    await expect(service.preview(5n, 9n)).resolves.toEqual({
      allowed: true,
      refund_amount: 800,
    });
  });

  it('allows an unpaid booking with nothing to refund', async () => {
    const { db, service } = setup({ status: 'HELD' });
    await expect(service.preview(5n, 9n)).resolves.toEqual({
      allowed: true,
      refund_amount: 0,
    });
    expect(db.payment.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ['the trip has departed', { items: [item('DEPARTED')] }],
    ['the booking is already cancelled', { status: 'CANCELLED' }],
    ['there is no captured payment', { payment: null }],
  ])('refuses when %s', async (_name, options) => {
    const { service } = setup(options);
    await expect(service.preview(5n, 9n)).resolves.toEqual({
      allowed: false,
      refund_amount: 0,
    });
  });
});
