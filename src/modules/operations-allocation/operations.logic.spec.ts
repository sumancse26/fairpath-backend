import { describe, expect, it, vi } from 'vitest';
import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { moveUnitsInTx } from './allocation/move-units.js';
import { sameHoldRequest, type HoldResult } from './holds/holds.service.js';
import { pickQuotaUnits, ruleCoversTrip } from './allocation/rule-scope.js';
import { freeQty, unitStatusFor } from './common/inventory.js';
import { generateTripsSchema, tripDelaySchema } from './dto/operations.dto.js';
import {
  buildStops,
  buildTripCode,
  buildUnitDrafts,
  departureInstant,
  parseDate,
  pickBaseFare,
  scheduleDates,
  shiftStops,
  type FareRuleCandidate,
  type LayoutPartInput,
} from './trips/trip-generation.js';
import { planSwap, type SwapOldUnit } from './trips/trip-swap.js';
import { assertTripMove, canMoveTrip } from './trips/trip-status.js';

describe('unit status', () => {
  const u = (capacity: number, heldQty: number, soldQty: number) => ({
    capacity,
    heldQty,
    soldQty,
  });

  it('is AVAILABLE with room, HELD when only held seats fill it, SOLD when sold out', () => {
    expect(unitStatusFor('AVAILABLE', u(1, 0, 0))).toBe('AVAILABLE');
    expect(unitStatusFor('AVAILABLE', u(1, 1, 0))).toBe('HELD');
    expect(unitStatusFor('HELD', u(1, 0, 0))).toBe('AVAILABLE');
    expect(unitStatusFor('HELD', u(1, 0, 1))).toBe('SOLD');
  });

  it('keeps a standing zone available until every place is held', () => {
    expect(unitStatusFor('AVAILABLE', u(10, 4, 3))).toBe('AVAILABLE');
    expect(unitStatusFor('AVAILABLE', u(10, 7, 3))).toBe('HELD');
    expect(freeQty(u(10, 4, 3))).toBe(3);
  });

  it('never changes a BLOCKED or CREW unit', () => {
    expect(unitStatusFor('BLOCKED', u(1, 0, 0))).toBe('BLOCKED');
    expect(unitStatusFor('CREW', u(1, 1, 0))).toBe('CREW');
  });
});

describe('trip status flow', () => {
  it('allows the forward flow and reopening a closed trip', () => {
    expect(canMoveTrip('SCHEDULED', 'OPEN')).toBe(true);
    expect(canMoveTrip('OPEN', 'CLOSED')).toBe(true);
    expect(canMoveTrip('CLOSED', 'OPEN')).toBe(true);
    expect(canMoveTrip('BOARDING', 'DEPARTED')).toBe(true);
    expect(canMoveTrip('DEPARTED', 'COMPLETED')).toBe(true);
  });

  it('lets any live trip be cancelled but nothing leave a terminal state', () => {
    expect(canMoveTrip('OPEN', 'CANCELLED')).toBe(true);
    expect(canMoveTrip('DEPARTED', 'CANCELLED')).toBe(true);
    expect(canMoveTrip('COMPLETED', 'CANCELLED')).toBe(false);
    expect(canMoveTrip('CANCELLED', 'OPEN')).toBe(false);
  });

  it('refuses skipping steps and moving to the same status with a 409', () => {
    expect(canMoveTrip('SCHEDULED', 'DEPARTED')).toBe(false);
    expect(canMoveTrip('OPEN', 'OPEN')).toBe(false);
    expect(() => assertTripMove('SCHEDULED', 'COMPLETED')).toThrow(
      ConflictException,
    );
  });
});

describe('trip generation', () => {
  it('lists the dates a schedule runs, within its validity window', () => {
    // 2026-11-02 is a Monday.
    const dates = scheduleDates(
      {
        daysOfWeek: [1, 3, 5],
        validFrom: parseDate('2026-11-04'),
        validTo: parseDate('2026-11-13'),
      },
      parseDate('2026-11-02'),
      parseDate('2026-11-15'),
    ).map((d) => d.toISOString().slice(0, 10));
    expect(dates).toEqual([
      '2026-11-04',
      '2026-11-06',
      '2026-11-09',
      '2026-11-11',
      '2026-11-13',
    ]);
  });

  it('treats Sunday as ISO weekday 7', () => {
    const dates = scheduleDates(
      { daysOfWeek: [7], validFrom: null, validTo: null },
      parseDate('2026-11-01'),
      parseDate('2026-11-08'),
    ).map((d) => d.toISOString().slice(0, 10));
    expect(dates).toEqual(['2026-11-01', '2026-11-08']);
  });

  it('reads the departure clock as UTC+06:00', () => {
    const at = departureInstant(
      parseDate('2026-11-09'),
      new Date('1970-01-01T08:30:00Z'),
    );
    expect(at.toISOString()).toBe('2026-11-09T02:30:00.000Z');
  });

  it('builds stops with the first arrival and last departure empty', () => {
    const departure = new Date('2026-11-09T02:30:00Z');
    const stops = buildStops(
      [
        { seq: 2, locationId: 20n, offsetMinutes: 180 },
        { seq: 1, locationId: 10n, offsetMinutes: 0 },
        { seq: 3, locationId: 30n, offsetMinutes: 360 },
      ],
      departure,
    );
    expect(stops.map((s) => s.seq)).toEqual([1, 2, 3]);
    expect(stops[0]!.scheduledArr).toBeNull();
    expect(stops[0]!.scheduledDep).toEqual(departure);
    expect(stops[1]!.scheduledArr).toEqual(new Date('2026-11-09T05:30:00Z'));
    expect(stops[2]!.scheduledDep).toBeNull();
  });

  it('names a trip after its date and schedule', () => {
    expect(buildTripCode(7n, parseDate('2026-11-09'))).toBe('TRIP-20261109-7');
  });

  it('rejects a range longer than 31 days and a reversed range', () => {
    const ok = generateTripsSchema.safeParse({
      schedule_id: 1,
      from_date: '2026-11-01',
      to_date: '2026-11-30',
    });
    expect(ok.success).toBe(true);
    expect(
      generateTripsSchema.safeParse({
        schedule_id: 1,
        from_date: '2026-11-01',
        to_date: '2026-12-15',
      }).success,
    ).toBe(false);
    expect(
      generateTripsSchema.safeParse({
        schedule_id: 1,
        from_date: '2026-11-10',
        to_date: '2026-11-01',
      }).success,
    ).toBe(false);
  });
});

describe('unit drafts', () => {
  const cell = (id: bigint, label: string, type: bigint) => ({
    id,
    parentCellId: null,
    rowIndex: 0,
    colIndex: Number(id),
    label,
    cellTypeId: type,
    unitTypeId: 5n,
    positionId: 6n,
    capacity: 1,
  });
  const sellable = new Set([1n]);

  it('makes a unit for each sellable cell only', () => {
    const parts: LayoutPartInput[] = [
      {
        partNo: 1,
        name: 'Main',
        layoutId: 1n,
        layoutVersion: 1,
        cells: [cell(1n, '1A', 1n), cell(2n, '', 2n), cell(3n, '1B', 1n)],
      },
    ];
    expect(buildUnitDrafts(parts, sellable).map((d) => d.label)).toEqual([
      '1A',
      '1B',
    ]);
  });

  it('prefixes labels with the part number when a resource has several parts', () => {
    const parts: LayoutPartInput[] = [
      {
        partNo: 1,
        name: 'Motor',
        layoutId: 1n,
        layoutVersion: 1,
        cells: [cell(1n, '1A', 1n)],
      },
      {
        partNo: 2,
        name: 'Trailer',
        layoutId: 2n,
        layoutVersion: 1,
        cells: [cell(2n, '1A', 1n)],
      },
    ];
    expect(buildUnitDrafts(parts, sellable).map((d) => d.label)).toEqual([
      'P1-1A',
      'P2-1A',
    ]);
  });

  it('fails with 422 when nothing is sellable', () => {
    expect(() =>
      buildUnitDrafts(
        [
          {
            partNo: 1,
            name: 'A',
            layoutId: 1n,
            layoutVersion: 1,
            cells: [cell(1n, '', 2n)],
          },
        ],
        sellable,
      ),
    ).toThrow(UnprocessableEntityException);
  });
});

describe('pickBaseFare', () => {
  const dep = new Date('2026-11-09T02:30:00Z');
  const rule = (over: Partial<FareRuleCandidate>): FareRuleCandidate => ({
    id: 1n,
    serviceLineId: null,
    amount: 100n,
    currencyId: 1n,
    priority: 10,
    version: 1,
    validFrom: null,
    validTo: null,
    ...over,
  });

  it('prefers a service-line rule, then priority, then version', () => {
    const picked = pickBaseFare(
      [
        rule({ id: 1n, priority: 99 }),
        rule({ id: 2n, serviceLineId: 7n, priority: 1 }),
        rule({ id: 3n, serviceLineId: 7n, priority: 5 }),
        rule({ id: 4n, serviceLineId: 7n, priority: 5, version: 2 }),
      ],
      7n,
      dep,
    );
    expect(picked?.id).toBe(4n);
  });

  it('ignores other lines, expired, not-yet-valid and zero-amount rules', () => {
    expect(
      pickBaseFare(
        [
          rule({ id: 1n, serviceLineId: 8n }),
          rule({ id: 2n, validTo: new Date('2026-11-01T00:00:00Z') }),
          rule({ id: 3n, validFrom: new Date('2026-12-01T00:00:00Z') }),
          rule({ id: 4n, amount: 0n }),
        ],
        7n,
        dep,
      ),
    ).toBeNull();
  });
});

describe('planSwap', () => {
  const draft = (label: string, unitTypeId = 5n, capacity = 1) => ({
    label,
    cellId: 1n,
    parentCellId: null,
    cellTypeId: 1n,
    unitTypeId,
    capacity,
    attributes: {},
  });
  const old = (
    id: bigint,
    label: string,
    occupied = 0,
    over: Partial<SwapOldUnit> = {},
  ): SwapOldUnit => ({
    id,
    label,
    unitTypeId: 5n,
    occupied,
    referenced: false,
    ...over,
  });

  it('keeps units that have the same label on the new layout', () => {
    const plan = planSwap(
      [old(1n, '1A', 1), old(2n, '1B')],
      [draft('1A'), draft('1B')],
    );
    expect(plan.keep.map((k) => k.oldId)).toEqual([1n, 2n]);
    expect(plan.create).toHaveLength(0);
  });

  it('moves an occupied seat to a free new seat of the same type when its label is gone', () => {
    const plan = planSwap([old(1n, '9Z', 1)], [draft('1A')]);
    expect(plan.keep).toEqual([{ oldId: 1n, draft: draft('1A') }]);
  });

  it('refuses with 409, naming the seat, when an occupied seat has nowhere to go', () => {
    expect(() => planSwap([old(1n, '9Z', 1)], [draft('1A', 99n)])).toThrow(
      ConflictException,
    );
    expect(() => planSwap([old(1n, '9Z', 1)], [draft('1A', 99n)])).toThrow(
      /9Z/,
    );
  });

  it('does not match a seat to a new one too small for what is sold on it', () => {
    expect(() =>
      planSwap([old(1n, 'ZONE', 5)], [draft('ZONE', 5n, 2)]),
    ).toThrow(ConflictException);
  });

  it('lets an occupied seat take a label before a free seat can claim it', () => {
    const plan = planSwap([old(1n, 'A1'), old(2n, 'Z9', 1)], [draft('A1')]);
    expect(plan.keep).toEqual([{ oldId: 2n, draft: draft('A1') }]);
    expect(plan.remove).toEqual([1n]);
  });

  it('prefers a new seat whose label no old seat uses when moving by type', () => {
    const plan = planSwap(
      [old(1n, 'A1'), old(2n, 'Z9', 1)],
      [draft('A1'), draft('B1')],
    );
    expect(plan.keep).toEqual([
      { oldId: 2n, draft: draft('B1') },
      { oldId: 1n, draft: draft('A1') },
    ]);
    expect(plan.create).toHaveLength(0);
  });

  it('removes free unmatched seats, blocks referenced ones and creates the rest', () => {
    const plan = planSwap(
      [
        old(1n, '1A'),
        old(2n, 'OLD1'),
        old(3n, 'OLD2', 0, { referenced: true }),
      ],
      [draft('1A'), draft('NEW')],
    );
    expect(plan.keep.map((k) => k.oldId)).toEqual([1n]);
    expect(plan.remove).toEqual([2n]);
    expect(plan.block).toEqual([3n]);
    expect(plan.create.map((d) => d.label)).toEqual(['NEW']);
  });
});

describe('allocation rule scope', () => {
  const trip = {
    id: 9n,
    tenantId: 1n,
    productTypeId: 2n,
    serviceLineId: 3n,
    resourceId: 4n,
    offeringId: 5n,
  };

  it('covers a trip by tenant, product type, line, offering, resource or trip id', () => {
    expect(ruleCoversTrip({ scopeCode: 'TENANT', scopeId: 1n }, trip)).toBe(
      true,
    );
    expect(
      ruleCoversTrip({ scopeCode: 'PRODUCT_TYPE', scopeId: 2n }, trip),
    ).toBe(true);
    expect(
      ruleCoversTrip({ scopeCode: 'SERVICE_LINE', scopeId: 3n }, trip),
    ).toBe(true);
    expect(ruleCoversTrip({ scopeCode: 'RESOURCE', scopeId: 4n }, trip)).toBe(
      true,
    );
    expect(ruleCoversTrip({ scopeCode: 'OFFERING', scopeId: 5n }, trip)).toBe(
      true,
    );
    expect(ruleCoversTrip({ scopeCode: 'TRIP', scopeId: 9n }, trip)).toBe(true);
  });

  it('does not cover a different id or a branch/agent scope', () => {
    expect(
      ruleCoversTrip({ scopeCode: 'SERVICE_LINE', scopeId: 99n }, trip),
    ).toBe(false);
    expect(ruleCoversTrip({ scopeCode: 'BRANCH', scopeId: 1n }, trip)).toBe(
      false,
    );
    expect(
      ruleCoversTrip(
        { scopeCode: 'OFFERING', scopeId: 5n },
        { ...trip, offeringId: null },
      ),
    ).toBe(false);
  });

  it('takes the lowest-id units of the quota unit types, up to the count', () => {
    const units = [
      { id: 5n, unitTypeId: 1n },
      { id: 2n, unitTypeId: 2n },
      { id: 3n, unitTypeId: 1n },
      { id: 1n, unitTypeId: 1n },
    ];
    expect(pickQuotaUnits(units, [1n], 2)).toEqual([1n, 3n]);
    expect(pickQuotaUnits(units, [], 3)).toEqual([1n, 2n, 3n]);
    expect(pickQuotaUnits(units, [9n], 3)).toEqual([]);
  });
});

describe('delay body', () => {
  it('needs a non-zero number of minutes', () => {
    expect(tripDelaySchema.safeParse({ delay_minutes: 15 }).success).toBe(true);
    expect(tripDelaySchema.safeParse({ delay_minutes: 0 }).success).toBe(false);
    expect(tripDelaySchema.safeParse({ delay_minutes: 5000 }).success).toBe(
      false,
    );
  });
});

describe('shiftStops', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h));
  const stops = [
    { seq: 1, scheduledArr: null, scheduledDep: at(8) },
    { seq: 2, scheduledArr: at(10), scheduledDep: at(10) },
    { seq: 3, scheduledArr: at(12), scheduledDep: null },
  ];

  it('shifts only the stops from the given sequence', () => {
    const out = shiftStops(stops, 2, 30);
    expect(out.map((s) => s.seq)).toEqual([2, 3]);
    expect(out[0]!.scheduledArr).toEqual(
      new Date(at(10).getTime() + 1_800_000),
    );
    expect(out[1]!.scheduledDep).toBeNull();
  });

  it('refuses an early shift that puts a stop before the one ahead of it', () => {
    expect(() => shiftStops(stops, 2, -180)).toThrow(
      UnprocessableEntityException,
    );
    expect(shiftStops(stops, 1, -180)).toHaveLength(3);
  });

  it('refuses a sequence past the last stop', () => {
    expect(() => shiftStops(stops, 9, 10)).toThrow(/no stop/);
  });
});

describe('hold idempotency', () => {
  const saved = {
    hold: { trip_id: 7 },
    items: [{ trip_unit_id: 3 }, { trip_unit_id: 1 }],
  } as unknown as HoldResult;

  it('replays only the same trip and set of seats', () => {
    expect(sameHoldRequest(saved, 7, [1n, 3n, 1n])).toBe(true);
    expect(sameHoldRequest(saved, 8, [1n, 3n])).toBe(false);
    expect(sameHoldRequest(saved, 7, [1n])).toBe(false);
    expect(sameHoldRequest(saved, 7, [1n, 4n])).toBe(false);
  });
});

describe('moveUnitsInTx', () => {
  const unit = (id: bigint, over: object = {}) => ({
    id,
    poolId: 1n,
    heldQty: 0,
    soldQty: 0,
    status: { code: 'AVAILABLE' },
    ...over,
  });
  const txWith = (units: object[], status = 'OPEN') => ({
    $executeRaw: vi.fn(),
    trip: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: 9n, status: { code: status } }),
    },
    tripUnit: {
      findMany: vi.fn().mockResolvedValue(units),
      updateMany: vi.fn(),
    },
    allocationEvent: { createManyAndReturn: vi.fn().mockResolvedValue([]) },
  });
  const params = (unitIds: bigint[]) => ({
    tenantId: 1n,
    tripId: 9n,
    unitIds,
    toPoolId: 2n,
    actorId: 5n,
    reason: null,
  });

  it('frees moved seats from their branch or agent quota', async () => {
    const tx = txWith([unit(1n)]);
    await moveUnitsInTx(tx as never, params([1n]));
    expect(tx.tripUnit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          poolId: 2n,
          branchId: null,
          agentId: null,
        }),
      }),
    );
  });

  it('refuses a multi-place unit that is still partly held or sold', async () => {
    const tx = txWith([unit(1n, { heldQty: 1 })]);
    await expect(moveUnitsInTx(tx as never, params([1n]))).rejects.toThrow(
      ConflictException,
    );
    expect(tx.tripUnit.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a trip that has already departed', async () => {
    const tx = txWith([unit(1n)], 'DEPARTED');
    await expect(moveUnitsInTx(tx as never, params([1n]))).rejects.toThrow(
      /DEPARTED/,
    );
  });
});
