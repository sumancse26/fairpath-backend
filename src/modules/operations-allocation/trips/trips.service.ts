import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  pickQuotaUnits,
  ruleCoversTrip,
  type TripContext,
} from '../allocation/rule-scope.js';
import { OperationsAccessService } from '../common/operations-access.service.js';
import type {
  GenerateTripsDto,
  TripChangesQuery,
  TripDelayDto,
  TripListQuery,
  TripSearchQuery,
  TripStatusDto,
} from '../dto/operations.dto.js';
import {
  shiftStops,
  buildStops,
  buildTripCode,
  departureInstant,
  formatDateKey,
  parseDate,
  pickBaseFare,
  scheduleDates,
} from './trip-generation.js';
import {
  TRIP_SELECT,
  TRIP_WITH_LAYOUT,
  toStop,
  toTrip,
} from './trip-shared.js';
import { TripSupportService } from './trip-support.service.js';
import {
  PRE_DEPARTURE_STATUSES,
  assertTripMove,
  eventForStatus,
} from './trip-status.js';

const SORT_FIELDS = {
  id: 'id',
  departure_date: 'departureDate',
  trip_code: 'tripCode',
  created_at: 'createdAt',
};

const MAX_SEARCH_CANDIDATES = 500;

@Injectable()
export class TripsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly support: TripSupportService,
  ) {}

  // ------------------------------------------------------------- reading

  async list(
    user: AuthUser | undefined,
    query: TripListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.read',
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'departureDate',
      dir: 'desc',
    });
    const where: Prisma.TripWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(query.service_line_id !== undefined && {
        serviceLineId: BigInt(query.service_line_id),
      }),
      ...(query.resource_id !== undefined && {
        resourceId: BigInt(query.resource_id),
      }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
      ...((query.date_from || query.date_to) && {
        departureDate: {
          ...(query.date_from && { gte: parseDate(query.date_from) }),
          ...(query.date_to && { lte: parseDate(query.date_to) }),
        },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.trip.findMany({
        where,
        select: TRIP_SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.trip.count({ where }),
    ]);
    return paginated(rows.map(toTrip), total, page, limit);
  }

  /** One trip with its layout snapshot and stops. */
  async get(user: AuthUser | undefined, id: number, tenantHeader?: string) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.read',
      tenantHeader,
      false,
    );
    const row = await this.support.findTrip(BigInt(id), caller.tenantId, true);
    const stops = await this.db.tripStop.findMany({
      where: { tripId: row.id },
      orderBy: { seq: 'asc' },
    });
    return { ...toTrip(row), stops: stops.map(toStop) };
  }

  async changes(
    user: AuthUser | undefined,
    id: number,
    query: TripChangesQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.read',
      tenantHeader,
      false,
    );
    const trip = await this.support.findTrip(
      BigInt(id),
      caller.tenantId,
      false,
    );
    const { page, limit } = query;
    const where = { tripId: trip.id };
    const [rows, total] = await Promise.all([
      this.db.tripChange.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.tripChange.count({ where }),
    ]);
    return paginated(
      rows.map((c) => ({
        id: Number(c.id),
        trip_id: Number(c.tripId),
        actor_id: c.actorId === null ? null : Number(c.actorId),
        change_type_id: Number(c.changeTypeId),
        old_value: c.oldValue,
        new_value: c.newValue,
        created_at: c.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    );
  }

  /**
   * Trips that serve origin to destination on a date and still have seats the
   * caller's channel can sell. Availability is counted live from the units.
   */
  async search(
    user: AuthUser | CustomerPrincipal | undefined,
    query: TripSearchQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.read',
      tenantHeader,
      false,
    );
    if (query.origin_id === query.destination_id) {
      throw new BadRequestException('origin_id and destination_id must differ');
    }
    const openId = await this.ops.idOf('TRIP_STATUS', 'OPEN');
    const origin = BigInt(query.origin_id);
    const destination = BigInt(query.destination_id);

    const candidates = await this.db.trip.findMany({
      where: {
        statusId: openId,
        departureDate: parseDate(query.date),
        ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
        ...(query.offering_id !== undefined && {
          offeringSnapshot: {
            path: ['offering_id'],
            equals: query.offering_id,
          },
        }),
        AND: [
          { tripStops: { some: { locationId: origin } } },
          { tripStops: { some: { locationId: destination } } },
        ],
      },
      select: {
        ...TRIP_SELECT,
        tripStops: {
          where: { locationId: { in: [origin, destination] } },
          select: {
            seq: true,
            locationId: true,
            scheduledArr: true,
            scheduledDep: true,
          },
        },
      },
      orderBy: [{ id: 'asc' }],
      take: MAX_SEARCH_CANDIDATES,
    });

    const now = Date.now();
    const served = candidates.flatMap((t) => {
      const from = t.tripStops.find((s) => s.locationId === origin);
      const to = t.tripStops.find((s) => s.locationId === destination);
      // Skip trips that already left the origin: nothing there can be sold.
      const gone = !!from?.scheduledDep && from.scheduledDep.getTime() <= now;
      return from && to && from.seq < to.seq && !gone
        ? [{ trip: t, from, to }]
        : [];
    });
    await this.support.settleTrips(served.map((s) => s.trip));

    const poolFilter = await this.support.holdableFilter(caller);
    const tripIds = served.map((s) => s.trip.id);
    const sums =
      tripIds.length === 0
        ? []
        : await this.db.tripUnit.groupBy({
            by: ['tripId'],
            where: {
              tripId: { in: tripIds },
              status: { code: 'AVAILABLE' },
              ...poolFilter,
            },
            _sum: { capacity: true, heldQty: true, soldQty: true },
            _min: { currentPrice: true },
          });
    const stats = new Map(
      sums.map((s) => [
        s.tripId,
        {
          seats:
            (s._sum.capacity ?? 0) -
            (s._sum.heldQty ?? 0) -
            (s._sum.soldQty ?? 0),
          priceFrom: s._min.currentPrice,
        },
      ]),
    );

    const matches = served
      .map((s) => ({ ...s, stat: stats.get(s.trip.id) }))
      .filter((s) => (s.stat?.seats ?? 0) >= query.travelers)
      .sort(
        (a, b) =>
          (a.from.scheduledDep?.getTime() ?? 0) -
          (b.from.scheduledDep?.getTime() ?? 0),
      );
    const { page, limit } = query;
    const rows = matches.slice((page - 1) * limit, page * limit).map((m) => ({
      ...toTrip(m.trip),
      available_seats: m.stat!.seats,
      price_from:
        m.stat!.priceFrom === null || m.stat!.priceFrom === undefined
          ? null
          : Number(m.stat!.priceFrom),
      origin_stop: toStop({ tripId: m.trip.id, ...m.from }),
      destination_stop: toStop({ tripId: m.trip.id, ...m.to }),
    }));
    return paginated(rows, matches.length, page, limit);
  }

  // ------------------------------------------------------------- generate

  /**
   * Generates trips from a schedule for each matching date in the range. Each
   * trip freezes the layout and fares at that moment (snapshots), copies the
   * service line's stops with real times and creates one unit per sellable
   * seat. A date that already has its trip is skipped.
   */
  async generate(
    user: AuthUser | undefined,
    dto: GenerateTripsDto,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.manage',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const actorId = this.access.requireUser(user).id;

    const schedule = await this.db.schedule.findFirst({
      where: { id: BigInt(dto.schedule_id), tenantId },
      select: {
        id: true,
        serviceLineId: true,
        resourceId: true,
        daysOfWeek: true,
        departureTime: true,
        validFrom: true,
        validTo: true,
        serviceLine: {
          select: {
            productTypeId: true,
            status: { select: { code: true } },
            serviceStops: {
              select: { seq: true, locationId: true, offsetMinutes: true },
              orderBy: { seq: 'asc' },
            },
          },
        },
      },
    });
    if (!schedule) {
      throw new NotFoundException(`Schedule ${dto.schedule_id} not found`);
    }
    if (schedule.resourceId === null) {
      throw new UnprocessableEntityException(
        'Schedule has no resource; assign one before generating trips',
      );
    }
    if (schedule.serviceLine.status.code === 'INACTIVE') {
      throw new UnprocessableEntityException('Service line is inactive');
    }
    if (schedule.serviceLine.serviceStops.length < 2) {
      throw new UnprocessableEntityException(
        'Service line needs at least two stops before trips can be generated',
      );
    }

    const dates = scheduleDates(
      schedule,
      parseDate(dto.from_date),
      parseDate(dto.to_date),
    );
    if (dates.length === 0) {
      throw new UnprocessableEntityException(
        'The schedule does not run on any date in that range',
      );
    }
    // A trip whose departure has already passed can never be sold.
    const now = Date.now();
    const past = dates.filter(
      (d) => departureInstant(d, schedule.departureTime).getTime() <= now,
    );
    const upcoming = dates.filter((d) => !past.includes(d));
    if (upcoming.length === 0) {
      throw new UnprocessableEntityException(
        'Every departure in that range has already passed',
      );
    }

    const layout = await this.support.loadResourceLayout(
      tenantId,
      schedule.resourceId,
      schedule.serviceLine.productTypeId,
    );
    const supplyModeId = dto.supply_mode_id
      ? (
          await this.ops.assertLookup(
            dto.supply_mode_id,
            'SUPPLY_MODE',
            'supply_mode_id',
          )
        ).id
      : await this.ops.idOf('SUPPLY_MODE', 'PLATFORM_OWNED', 'supply_mode');

    const [scheduledId, availableId, sharedId, baseTypeId] = await Promise.all([
      this.ops.idOf('TRIP_STATUS', 'SCHEDULED'),
      this.ops.idOf('TRIP_UNIT_STATUS', 'AVAILABLE'),
      this.ops.idOf('ALLOCATION_POOL', 'SHARED', 'pool'),
      this.ops.idOf('PRICE_COMPONENT_TYPE', 'BASE', 'component_type'),
    ]);

    const [fareRules, offering, rules] = await Promise.all([
      this.db.fareRule.findMany({
        where: {
          tenantId,
          offeringId: layout.resource.offeringId,
          isActive: true,
        },
        select: {
          id: true,
          serviceLineId: true,
          componentTypeId: true,
          amount: true,
          percent: true,
          currencyId: true,
          priority: true,
          version: true,
          validFrom: true,
          validTo: true,
        },
      }),
      this.db.offering.findUnique({
        where: { id: layout.resource.offeringId },
        select: { id: true, name: true, version: true },
      }),
      this.db.allocationRule.findMany({
        where: { tenantId },
        select: {
          id: true,
          branchId: true,
          agentId: true,
          scopeId: true,
          poolId: true,
          quotaUnitIds: true,
          quotaCount: true,
          scopeType: { select: { code: true } },
        },
        orderBy: { id: 'asc' },
      }),
    ]);

    const plan = upcoming.map((date) => {
      const departure = departureInstant(date, schedule.departureTime);
      const base = pickBaseFare(
        fareRules.filter((r) => r.componentTypeId === baseTypeId),
        schedule.serviceLineId,
        departure,
      );
      if (!base) {
        throw new UnprocessableEntityException(
          `No active BASE fare rule applies on ${date.toISOString().slice(0, 10)}; add one before generating trips`,
        );
      }
      return {
        date,
        departure,
        base,
        code: buildTripCode(schedule.id, date),
      };
    });

    const existing = await this.db.trip.findMany({
      where: { tenantId, tripCode: { in: plan.map((p) => p.code) } },
      select: { tripCode: true },
    });
    const have = new Set(existing.map((t) => t.tripCode));

    const created: ReturnType<typeof toTrip>[] = [];
    const skipped: { date: string; trip_code: string; reason: string }[] =
      past.map((date) => ({
        date: formatDateKey(date),
        trip_code: buildTripCode(schedule.id, date),
        reason: 'DEPARTURE_PASSED',
      }));
    const skip = (p: { date: Date; code: string }) =>
      skipped.push({
        date: formatDateKey(p.date),
        trip_code: p.code,
        reason: 'ALREADY_EXISTS',
      });

    // The vehicle must be free for every new trip before any is created.
    const fresh = plan.filter((p) => !have.has(p.code));
    for (const p of fresh) {
      await this.support.assertResourceFree(
        {
          id: 0n,
          departureDate: p.date,
          tripStops: buildStops(schedule.serviceLine.serviceStops, p.departure),
        },
        schedule.resourceId,
        tenantId,
      );
    }

    for (const p of plan) {
      if (have.has(p.code)) {
        skip(p);
        continue;
      }
      const stops = buildStops(schedule.serviceLine.serviceStops, p.departure);
      const offeringSnapshot = {
        offering_id: Number(layout.resource.offeringId),
        name: offering?.name ?? null,
        version: offering?.version ?? null,
        base_fare_rule_id: Number(p.base.id),
        fare_rules: fareRules
          .filter(
            (r) =>
              (r.serviceLineId === null ||
                r.serviceLineId === schedule.serviceLineId) &&
              (!r.validFrom || r.validFrom <= p.departure) &&
              (!r.validTo || r.validTo > p.departure),
          )
          .map((r) => ({
            id: Number(r.id),
            component_type_id: Number(r.componentTypeId),
            amount: Number(r.amount),
            percent: Number(r.percent),
            priority: r.priority,
            currency_id: Number(r.currencyId),
            service_line_id:
              r.serviceLineId === null ? null : Number(r.serviceLineId),
          })),
      };

      const trip = await this.db.$transaction(
        async (tx) => {
          // trip_code has no unique index, so serialise concurrent generation.
          await this.ops.lock(tx, `trip-code:${tenantId}:${p.code}`);
          const dup = await tx.trip.findFirst({
            where: { tenantId, tripCode: p.code },
            select: { id: true },
          });
          if (dup) {
            return null;
          }
          // Same lock as a vehicle swap, so the two cannot double-book it.
          await this.ops.lock(
            tx,
            `resource:${tenantId}:${schedule.resourceId}`,
          );
          await this.support.assertResourceFree(
            { id: 0n, departureDate: p.date, tripStops: stops },
            schedule.resourceId!,
            tenantId,
          );
          const row = await tx.trip.create({
            data: {
              tenantId,
              productTypeId: schedule.serviceLine.productTypeId,
              serviceLineId: schedule.serviceLineId,
              resourceId: schedule.resourceId,
              tripCode: p.code,
              departureDate: p.date,
              statusId: scheduledId,
              supplyModeId,
              layoutSnapshot: layout.snapshot as Prisma.InputJsonValue,
              offeringSnapshot: offeringSnapshot as Prisma.InputJsonValue,
              policyVersion: 1,
            },
            select: TRIP_WITH_LAYOUT,
          });
          await tx.tripStop.createMany({
            data: stops.map((s) => ({ tripId: row.id, ...s })),
          });
          const units = await this.support.createUnits(tx, {
            tenantId,
            tripId: row.id,
            drafts: layout.drafts,
            statusId: availableId,
            poolId: sharedId,
            price: p.base.amount,
            currencyId: p.base.currencyId,
          });
          await this.applyQuotas(tx, {
            ctx: {
              id: row.id,
              tenantId,
              productTypeId: row.productTypeId,
              serviceLineId: row.serviceLineId,
              resourceId: row.resourceId,
              offeringId: layout.resource.offeringId,
            },
            units,
            sharedId,
            rules,
          });
          await this.access.audit(tx, {
            tenantId,
            actorId,
            action: 'CREATE',
            entity: 'TRIP',
            entityId: row.id,
            diff: {
              after: { trip_code: p.code, units: units.length },
            } as Prisma.InputJsonValue,
          });
          return row;
        },
        { timeout: 60_000 },
      );
      if (trip) {
        created.push(toTrip(trip));
      } else {
        skip(p);
      }
    }
    return { trips: created, skipped };
  }

  // ------------------------------------------------------------- changes

  /** Moves a trip along its status flow (open, close, board, depart, complete, cancel). */
  async changeStatus(
    user: AuthUser | undefined,
    id: number,
    dto: TripStatusDto,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.manage',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const actorId = BigInt(this.access.requireUser(user).id);
    const target = await this.ops.assertLookup(
      dto.status_id,
      'TRIP_STATUS',
      'status_id',
    );

    return this.db.$transaction(async (tx) => {
      await this.ops.lockTrip(tx, BigInt(id));
      const trip = await tx.trip.findFirst({
        where: { id: BigInt(id), tenantId },
        select: { ...TRIP_SELECT, status: { select: { code: true } } },
      });
      if (!trip) {
        throw new NotFoundException(`Trip ${id} not found`);
      }
      assertTripMove(trip.status.code, target.code);

      if (target.code === 'CANCELLED') {
        await this.cancelActiveHolds(tx, trip.id);
      }
      const updated = await tx.trip.update({
        where: { id: trip.id },
        data: { statusId: target.id, version: { increment: 1 } },
        select: TRIP_SELECT,
      });
      if (target.code === 'CANCELLED') {
        await this.ops.logTripChange(tx, {
          tenantId,
          tripId: trip.id,
          actorId,
          changeType: 'CANCEL',
          oldValue: trip.status.code,
          newValue: dto.reason ?? 'Cancelled',
        });
      }
      const eventCode = eventForStatus(target.code);
      if (eventCode) {
        await this.ops.writeOutbox(tx, {
          tenantId,
          eventCode,
          payload: {
            trip_id: Number(trip.id),
            trip_code: trip.tripCode,
            status: target.code,
          },
        });
      }
      await this.access.audit(tx, {
        tenantId,
        actorId: actorId.toString(),
        action: target.code === 'CANCELLED' ? 'CANCEL' : 'UPDATE',
        entity: 'TRIP',
        entityId: trip.id,
        diff: {
          status: { from: trip.status.code, to: target.code },
          reason: dto.reason ?? null,
        } as Prisma.InputJsonValue,
      });
      return toTrip(updated);
    });
  }

  /** Pushes stop times back (or forward) from a stop onward and records the delay. */
  async delay(
    user: AuthUser | undefined,
    id: number,
    dto: TripDelayDto,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.change',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const actorId = BigInt(this.access.requireUser(user).id);
    const fromSeq = dto.from_stop_seq ?? 1;

    return this.db.$transaction(async (tx) => {
      await this.ops.lockTrip(tx, BigInt(id));
      const trip = await tx.trip.findFirst({
        where: { id: BigInt(id), tenantId },
        select: { ...TRIP_SELECT, status: { select: { code: true } } },
      });
      if (!trip) {
        throw new NotFoundException(`Trip ${id} not found`);
      }
      if (
        !PRE_DEPARTURE_STATUSES.has(trip.status.code) &&
        trip.status.code !== 'DEPARTED'
      ) {
        throw new ConflictException(`Trip is ${trip.status.code}`);
      }
      const stops = await tx.tripStop.findMany({
        where: { tripId: trip.id },
        orderBy: { seq: 'asc' },
      });
      const shifted = shiftStops(stops, fromSeq, dto.delay_minutes);
      for (const s of shifted) {
        await tx.tripStop.update({
          where: { tripId_seq: { tripId: s.tripId, seq: s.seq } },
          data: { scheduledArr: s.scheduledArr, scheduledDep: s.scheduledDep },
        });
      }
      // Hold and booking spans copy the stop times; keep them in step.
      await tx.$executeRaw`
        UPDATE unit_span us
        SET start_time = CASE WHEN us.start_stop_seq >= ${fromSeq}
                              THEN us.start_time + make_interval(mins => ${dto.delay_minutes}::int)
                              ELSE us.start_time END,
            end_time = CASE WHEN us.end_stop_seq >= ${fromSeq}
                            THEN us.end_time + make_interval(mins => ${dto.delay_minutes}::int)
                            ELSE us.end_time END
        FROM trip_unit tu
        WHERE tu.id = us.trip_unit_id AND tu.trip_id = ${trip.id}
          AND us.end_stop_seq >= ${fromSeq}`;
      const updated = await tx.trip.update({
        where: { id: trip.id },
        data: { version: { increment: 1 } },
        select: TRIP_SELECT,
      });
      await this.ops.logTripChange(tx, {
        tenantId,
        tripId: trip.id,
        actorId,
        changeType: 'DELAY',
        oldValue: `from stop ${fromSeq}`,
        newValue: `${dto.delay_minutes > 0 ? '+' : ''}${dto.delay_minutes} min${dto.reason ? `: ${dto.reason}` : ''}`,
      });
      await this.ops.writeOutbox(tx, {
        tenantId,
        eventCode: 'TRIP_DELAYED',
        payload: {
          trip_id: Number(trip.id),
          trip_code: trip.tripCode,
          delay_minutes: dto.delay_minutes,
          from_stop_seq: fromSeq,
        },
      });
      return toTrip(updated);
    });
  }
  // ------------------------------------------------------------- helpers
  /** Releases every ACTIVE hold of a trip (when it is cancelled). */
  private async cancelActiveHolds(
    tx: Prisma.TransactionClient,
    tripId: bigint,
  ): Promise<void> {
    const [activeId, releasedId] = await Promise.all([
      this.ops.idOf('HOLD_STATUS', 'ACTIVE'),
      this.ops.idOf('HOLD_STATUS', 'RELEASED'),
    ]);
    const holds = await tx.hold.findMany({
      where: { tripId, statusId: activeId },
      select: { id: true },
    });
    const ids = holds.map((h) => h.id);
    await this.ops.freeHoldUnits(tx, ids);
    await tx.hold.updateMany({
      where: { id: { in: ids } },
      data: { statusId: releasedId },
    });
  }

  /** Gives each allocation rule that covers the trip its quota of units. */
  private async applyQuotas(
    tx: Prisma.TransactionClient,
    p: {
      ctx: TripContext;
      units: { id: bigint; unitTypeId: bigint }[];
      sharedId: bigint;
      rules: {
        id: bigint;
        branchId: bigint | null;
        agentId: bigint | null;
        scopeId: bigint;
        poolId: bigint;
        quotaUnitIds: bigint[];
        quotaCount: number;
        scopeType: { code: string };
      }[];
    },
  ): Promise<void> {
    let free = [...p.units];
    for (const rule of p.rules) {
      if (
        rule.poolId === p.sharedId ||
        !ruleCoversTrip(
          { scopeCode: rule.scopeType.code, scopeId: rule.scopeId },
          p.ctx,
        )
      ) {
        continue;
      }
      const picked = pickQuotaUnits(free, rule.quotaUnitIds, rule.quotaCount);
      if (picked.length === 0) {
        continue;
      }
      const taken = new Set(picked);
      free = free.filter((u) => !taken.has(u.id));
      await tx.tripUnit.updateMany({
        where: { id: { in: picked } },
        data: {
          poolId: rule.poolId,
          branchId: rule.branchId,
          agentId: rule.agentId,
        },
      });
      await tx.allocationEvent.createMany({
        data: picked.map((id) => ({
          tenantId: p.ctx.tenantId,
          tripId: p.ctx.id,
          tripUnitId: id,
          actorId: null,
          fromPoolId: p.sharedId,
          toPoolId: rule.poolId,
          reason: `Allocation rule ${rule.id} applied at trip creation`,
        })),
      });
    }
  }
}
