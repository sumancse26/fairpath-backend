import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { DatabaseService } from '../../database/database.service.js';
import { OperationsAccessService } from '../operations-allocation/common/operations-access.service.js';
import { TripSupportService } from '../operations-allocation/trips/trip-support.service.js';
import {
  MAX_SEARCH_CANDIDATES,
  freeQty,
  onSaleWhere,
  rideBetween,
  type Caller,
} from '../operations-allocation/trips/trip-shared.js';
import { parseDate } from '../operations-allocation/trips/trip-generation.js';
import type { MarketplaceSearchQuery } from './marketplace.dto.js';

/** Operators that sell here: active, with a plan that lists them. */
const LISTED_TENANT = {
  status: { code: 'ACTIVE' },
  plan: {
    planFeatures: {
      some: { isEnabled: true, feature: { featureKey: 'MARKETPLACE_LISTING' } },
    },
  },
} satisfies Prisma.TenantWhereInput;

const TRIP_SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  serviceLineId: true,
  resourceId: true,
  tripCode: true,
  departureDate: true,
  offeringSnapshot: true,
  tenant: { select: { name: true } },
  tripStops: {
    orderBy: { seq: 'asc' },
    select: {
      seq: true,
      locationId: true,
      scheduledArr: true,
      scheduledDep: true,
      location: { select: { name: true, code: true, parentId: true } },
    },
  },
} satisfies Prisma.TripSelect;

type TripRow = Prisma.TripGetPayload<{ select: typeof TRIP_SELECT }>;

/**
 * What anyone may see without signing in. Every response is built field by
 * field: no pools, branches, agents, holds or travelers.
 */
@Injectable()
export class MarketplaceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly support: TripSupportService,
  ) {}

  async locations() {
    const rows = await this.db.location.findMany({
      select: {
        id: true,
        code: true,
        name: true,
        parentId: true,
        locationType: { select: { code: true } },
      },
      orderBy: { name: 'asc' },
    });
    return rows.map((l) => ({
      id: Number(l.id),
      code: l.code,
      name: l.name,
      type: l.locationType.code,
      parent_id: l.parentId === null ? null : Number(l.parentId),
    }));
  }

  /** The lookup values a traveler form needs, with their ids. */
  async bookingOptions() {
    const rows = await this.db.lookupDtl.findMany({
      where: {
        isActive: true,
        lookupMst: { code: { in: ['TRAVELER_TYPE', 'GENDER', 'COUNTRY'] } },
      },
      select: {
        id: true,
        code: true,
        label: true,
        lookupMst: { select: { code: true } },
      },
      orderBy: { id: 'asc' },
    });
    const group = (code: string) =>
      rows
        .filter((r) => r.lookupMst.code === code)
        .map((r) => ({ id: Number(r.id), code: r.code, label: r.label }));
    return {
      traveler_types: group('TRAVELER_TYPE'),
      genders: group('GENDER'),
      countries: group('COUNTRY'),
    };
  }

  async search(query: MarketplaceSearchQuery) {
    const [origins, destinations, openId] = await Promise.all([
      this.withChildren(query.origin_id),
      this.withChildren(query.destination_id),
      this.ops.idOf('TRIP_STATUS', 'OPEN'),
    ]);
    const candidates = await this.db.trip.findMany({
      where: {
        ...onSaleWhere(openId, parseDate(query.date), origins, destinations),
        tenant: LISTED_TENANT,
      },
      select: TRIP_SELECT,
      orderBy: { id: 'asc' },
      take: MAX_SEARCH_CANDIDATES,
    });

    const served = candidates.flatMap((trip) => {
      const ride = rideBetween(trip.tripStops, origins, destinations);
      return ride ? [{ trip, ...ride }] : [];
    });
    await this.support.settleTrips(served.map((s) => s.trip));

    const [stats, currencies] = await Promise.all([
      // The same seats whichever operator: marketplace pools, no branch seats.
      this.support.seatStats(
        served.map((s) => s.trip.id),
        this.visitor(0n),
      ),
      this.db.currency.findMany({ select: { id: true, code: true } }),
    ]);
    return served
      .flatMap(({ trip, from, to }) => {
        const stat = stats.get(trip.id);
        return stat && stat.seats >= query.travelers
          ? [
              {
                ...this.summary(trip),
                available_seats: stat.seats,
                price_from: Number(stat.priceFrom),
                currency:
                  currencies.find((c) => c.id === stat.currencyId)?.code ?? '',
                origin_stop: toStop(from),
                destination_stop: toStop(to),
              },
            ]
          : [];
      })
      .sort((a, b) =>
        (a.origin_stop.departs_at ?? '').localeCompare(
          b.origin_stop.departs_at ?? '',
        ),
      );
  }

  /** One trip on sale with its stops and seat map. */
  async trip(id: number) {
    const openId = await this.ops.idOf('TRIP_STATUS', 'OPEN');
    const trip = await this.db.trip.findFirst({
      where: { id: BigInt(id), statusId: openId, tenant: LISTED_TENANT },
      select: { ...TRIP_SELECT, layoutSnapshot: true },
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${id} not found`);
    }
    await this.support.settleTrips([trip]);

    const caller = this.visitor(trip.tenantId);
    const [units, sellable, cellTypes, limits] = await Promise.all([
      this.db.tripUnit.findMany({
        where: { tripId: trip.id },
        select: {
          id: true,
          unitLabel: true,
          currentPrice: true,
          capacity: true,
          heldQty: true,
          soldQty: true,
          attributes: true,
          status: { select: { code: true } },
          eligibilityLock: { select: { code: true } },
          currency: { select: { code: true } },
        },
        orderBy: { id: 'asc' },
      }),
      // Seats of other channels show as taken, without saying whose they are.
      this.db.tripUnit.findMany({
        where: {
          tripId: trip.id,
          ...(await this.support.holdableFilter(caller)),
        },
        select: { id: true },
      }),
      this.db.lookupDtl.findMany({
        where: { lookupMst: { code: 'CELL_TYPE' } },
        select: { id: true, code: true },
      }),
      this.ops.holdLimits(trip.tenantId),
    ]);

    const open = new Set(sellable.map((u) => u.id));
    const labels = new Set(units.map((u) => u.unitLabel));
    const fixtures = layoutCells(trip.layoutSnapshot)
      .filter((cell) => !cell.label || !labels.has(cell.label))
      .map((cell) => ({
        part_no: cell.part_no,
        row: cell.row_index,
        col: cell.col_index,
        type:
          cellTypes.find((t) => Number(t.id) === cell.cell_type_id)?.code ??
          'SEAT',
      }));

    return {
      ...this.summary(trip),
      stops: trip.tripStops.map(toStop),
      max_seats: limits.maxSeats,
      hold_minutes: limits.holdMinutes,
      seats: units.map((u) => {
        const at = (u.attributes ?? {}) as Partial<LayoutCell>;
        return {
          unit_id: Number(u.id),
          label: u.unitLabel,
          part_no: at.part_no ?? 1,
          row: at.row_index ?? 1,
          col: at.col_index ?? 1,
          price: Number(u.currentPrice),
          currency: u.currency.code,
          available:
            open.has(u.id) && u.status.code === 'AVAILABLE' && freeQty(u) > 0,
          eligibility: u.eligibilityLock?.code ?? null,
        };
      }),
      fixtures,
    };
  }

  private visitor(tenantId: bigint): Caller {
    return {
      kind: 'customer',
      tenantId,
      profileId: 0n,
      channelCode: 'MARKETPLACE',
    };
  }

  /** A city also means its terminals and stops. */
  private async withChildren(id: number): Promise<bigint[]> {
    const children = await this.db.location.findMany({
      where: { parentId: BigInt(id) },
      select: { id: true },
    });
    return [BigInt(id), ...children.map((c) => c.id)];
  }

  private summary(trip: TripRow) {
    const offering = trip.offeringSnapshot as { name?: unknown } | null;
    return {
      id: Number(trip.id),
      trip_code: trip.tripCode,
      departure_date: trip.departureDate?.toISOString().slice(0, 10) ?? null,
      operator: { id: Number(trip.tenantId), name: trip.tenant.name },
      offering_name: typeof offering?.name === 'string' ? offering.name : '',
    };
  }
}

interface LayoutCell {
  label?: string;
  part_no: number;
  row_index: number;
  col_index: number;
  cell_type_id: number;
}

function layoutCells(snapshot: Prisma.JsonValue | null): LayoutCell[] {
  const parts = (snapshot as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(parts)) return [];
  return (parts as { part_no: number; cells?: LayoutCell[] }[]).flatMap(
    (part) =>
      (part.cells ?? []).map((cell) => ({ ...cell, part_no: part.part_no })),
  );
}

export function toStop(s: TripRow['tripStops'][number]) {
  return {
    seq: s.seq,
    location_id: Number(s.locationId),
    name: s.location.name,
    code: s.location.code,
    arrives_at: s.scheduledArr?.toISOString() ?? null,
    departs_at: s.scheduledDep?.toISOString() ?? null,
  };
}
