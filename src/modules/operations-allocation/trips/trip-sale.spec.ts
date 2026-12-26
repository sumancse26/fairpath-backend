import { describe, expect, it, vi } from 'vitest';
import { rideBetween, type Caller } from './trip-shared.js';
import { TripSupportService } from './trip-support.service.js';

const later = new Date(Date.now() + 3_600_000);
const stop = (seq: number, id: bigint, scheduledDep: Date | null = later) => ({
  seq,
  locationId: id,
  scheduledDep,
});

describe('rideBetween', () => {
  const stops = [stop(2, 20n), stop(1, 10n), stop(3, 21n)];

  it('finds where to board and leave, whatever order the stops arrive in', () => {
    const ride = rideBetween(stops, [10n], [20n]);

    expect([ride?.from.seq, ride?.to.seq]).toEqual([1, 2]);
  });

  it('refuses the reverse direction', () => {
    expect(rideBetween(stops, [20n], [10n])).toBeNull();
  });

  it('takes the first matching stop of a city with several', () => {
    expect(rideBetween(stops, [10n], [21n, 20n])?.to.seq).toBe(2);
  });

  it('refuses a trip that already left the origin', () => {
    const gone = [stop(1, 10n, new Date(Date.now() - 1000)), stop(2, 20n)];

    expect(rideBetween(gone, [10n], [20n])).toBeNull();
  });
});

describe('TripSupportService.seatStats', () => {
  const sum = (
    currencyId: bigint,
    capacity: number,
    heldQty: number,
    soldQty: number,
    currentPrice: bigint,
  ) => ({
    tripId: 1n,
    currencyId,
    _sum: { capacity, heldQty, soldQty },
    _min: { currentPrice },
  });

  it('counts free seats and keeps the lowest fare with its own currency', async () => {
    const db = {
      tripUnit: {
        groupBy: vi
          .fn()
          .mockResolvedValue([sum(1n, 10, 2, 3, 500n), sum(2n, 4, 0, 1, 900n)]),
      },
    };
    const ops = { visiblePoolIds: vi.fn().mockResolvedValue([1n]) };
    const service = new TripSupportService(db as any, ops as any);

    const stats = await service.seatStats([1n], {
      kind: 'customer',
      tenantId: 1n,
      profileId: 1n,
      channelCode: 'MARKETPLACE',
    } as Caller);

    expect(stats.get(1n)).toEqual({
      seats: 8,
      priceFrom: 500n,
      currencyId: 1n,
    });
  });
});
