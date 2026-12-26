import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { MarketplaceService } from './marketplace.service.js';

function build(trip: unknown = null) {
  const db = {
    trip: { findFirst: vi.fn().mockResolvedValue(trip) },
    tripUnit: { findMany: vi.fn() },
    lookupDtl: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const ops = {
    idOf: vi.fn().mockResolvedValue(1n),
    holdLimits: vi.fn().mockResolvedValue({ maxSeats: 4, holdMinutes: 10 }),
  };
  const support = {
    settleTrips: vi.fn(),
    holdableFilter: vi.fn().mockResolvedValue({}),
  };
  return {
    service: new MarketplaceService(db as any, ops as any, support as any),
    db,
  };
}

describe('MarketplaceService.trip', () => {
  it('only reads open trips of active, listed operators', async () => {
    const { service, db } = build();

    await expect(service.trip(5)).rejects.toThrow(NotFoundException);

    expect(db.trip.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 5n,
      statusId: 1n,
      tenant: {
        status: { code: 'ACTIVE' },
        plan: {
          planFeatures: {
            some: { feature: { featureKey: 'MARKETPLACE_LISTING' } },
          },
        },
      },
    });
  });

  it('shows seats without pools, branches or counts', async () => {
    const { service, db } = build({
      id: 5n,
      tenantId: 2n,
      tripCode: 'T-5',
      departureDate: new Date('2026-12-30T00:00:00Z'),
      offeringSnapshot: { name: 'AC', fare_rules: ['secret'] },
      tenant: { name: 'Shohag' },
      tripStops: [],
      layoutSnapshot: null,
    });
    db.tripUnit.findMany
      .mockResolvedValueOnce([
        {
          id: 9n,
          unitLabel: 'A1',
          currentPrice: 50000n,
          capacity: 1,
          heldQty: 1,
          soldQty: 0,
          attributes: { part_no: 1, row_index: 2, col_index: 3 },
          status: { code: 'AVAILABLE' },
          eligibilityLock: null,
          currency: { code: 'BDT' },
        },
      ])
      .mockResolvedValueOnce([{ id: 9n }]);

    const trip = await service.trip(5);

    expect(trip.seats).toEqual([
      {
        unit_id: 9,
        label: 'A1',
        part_no: 1,
        row: 2,
        col: 3,
        price: 50000,
        currency: 'BDT',
        available: false,
        eligibility: null,
      },
    ]);
    expect(JSON.stringify(trip)).not.toContain('secret');
  });
});
