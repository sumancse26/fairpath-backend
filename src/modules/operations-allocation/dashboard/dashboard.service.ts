import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { ACTIVE_DUTY } from '../../crew-management/common/crew-rules.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { hasPermission } from '../../tenancy-access/feature-access/effective-access.js';
import type { DashboardQuery } from '../dto/dashboard.dto.js';
import { departureInstant, parseDate } from '../trips/trip-generation.js';
import {
  businessDate,
  crewStatus,
  dayRange,
  maskPhone,
  revenueByCurrency,
  vehicleWarning,
  type SalesRow,
} from './dashboard-rules.js';

/** Bookings whose money counts as the day's sales. */
const SOLD_STATUSES = ['CONFIRMED', 'BOARDED', 'COMPLETED'];
const PENDING_REFUND_STATUSES = ['REQUESTED', 'PENDING_APPROVAL'];
const MAX_TRIP_ROWS = 50;
const LATEST_BOOKINGS = 5;

/**
 * The console home. Every role may open it, so no single permission guards
 * the endpoint: each section needs its own and is `null` without it.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
  ) {}

  async get(
    user: AuthUser | undefined,
    query: DashboardQuery,
    tenantHeader?: string,
  ) {
    // Own company for staff; a super admin without one sees every company.
    const tenantId = await this.tenantAccess.resolveTenant(
      user,
      tenantHeader,
      false,
    );
    const can = async (permission: string) =>
      user!.isSuperAdmin ||
      hasPermission(
        this.db,
        { userId: user!.id, roleId: user!.roleId, tenantId: tenantId! },
        permission,
      );
    const [seesTrips, seesCrew, seesBookings, seesRefunds] = await Promise.all([
      can('trip.read'),
      can('crew.read'),
      can('booking.read'),
      can('refund.approve'),
    ]);

    const date = query.date ?? businessDate(new Date());
    const [trips, sales, refunds] = await Promise.all([
      seesTrips ? this.trips(tenantId, date, seesCrew) : null,
      seesBookings ? this.sales(tenantId, date) : null,
      seesRefunds ? this.refunds(tenantId) : null,
    ]);
    return { date, trips, sales, refunds };
  }

  private async trips(
    tenantId: bigint | undefined,
    date: string,
    withCrew: boolean,
  ) {
    const rows = await this.db.trip.findMany({
      where: {
        ...(tenantId !== undefined && { tenantId }),
        departureDate: parseDate(date),
        status: { code: { not: 'CANCELLED' } },
      },
      select: {
        id: true,
        tenantId: true,
        tripCode: true,
        productTypeId: true,
        serviceLineId: true,
        offeringSnapshot: true,
        status: { select: { code: true } },
        supplyMode: { select: { code: true } },
        serviceLine: { select: { name: true } },
        tripStops: {
          orderBy: { seq: 'asc' },
          take: 1,
          select: { scheduledDep: true },
        },
        resource: {
          select: {
            identifier: true,
            resourceDocuments: {
              select: {
                expiryDate: true,
                docType: { select: { code: true } },
              },
            },
          },
        },
        ...(withCrew && {
          tripCrews: {
            where: { dutyStatus: { code: { in: [...ACTIVE_DUTY] } } },
            select: { crewRoleId: true },
          },
        }),
      },
    });

    const tripIds = rows.map((t) => t.id);
    // A unit with child units is a container; counting both would double seats.
    const unitWhere: Prisma.TripUnitWhereInput = {
      tripId: { in: tripIds },
      tripUnitsByParentUnit: { none: {} },
    };
    const [units, statuses, staleHolds, requirements] = await Promise.all([
      this.db.tripUnit.groupBy({
        by: ['tripId', 'statusId'],
        where: unitWhere,
        _sum: { capacity: true, soldQty: true, heldQty: true },
      }),
      this.db.lookupDtl.findMany({
        where: { lookupMst: { code: 'TRIP_UNIT_STATUS' } },
        select: { id: true, code: true },
      }),
      // Holds expire lazily, so lapsed ones are still inside held_qty.
      this.db.holdItem.findMany({
        where: {
          tripUnit: unitWhere,
          hold: {
            status: { code: 'ACTIVE' },
            expiresAt: { lt: new Date() },
          },
        },
        select: { tripUnit: { select: { tripId: true } } },
      }),
      withCrew
        ? this.db.crewRequirement.findMany({
            where: {
              tenantId: { in: [...new Set(rows.map((t) => t.tenantId))] },
              offeringId: null,
            },
            select: {
              tenantId: true,
              productTypeId: true,
              serviceLineId: true,
              crewRoleId: true,
              minCount: true,
            },
          })
        : [],
    ]);
    const statusCode = new Map(statuses.map((s) => [s.id, s.code]));

    const items = rows.map((trip) => {
      const counts = { total: 0, sold: 0, held: 0, blocked: 0, crew: 0 };
      for (const unit of units) {
        if (unit.tripId !== trip.id) continue;
        const capacity = unit._sum.capacity ?? 0;
        counts.total += capacity;
        counts.sold += unit._sum.soldQty ?? 0;
        counts.held += unit._sum.heldQty ?? 0;
        const code = statusCode.get(unit.statusId);
        if (code === 'BLOCKED') counts.blocked += capacity;
        if (code === 'CREW') counts.crew += capacity;
      }
      const lapsed = staleHolds.filter((h) => h.tripUnit.tripId === trip.id);
      counts.held = Math.max(0, counts.held - lapsed.length);

      const departure = trip.tripStops[0]?.scheduledDep;
      return {
        id: Number(trip.id),
        trip_code: trip.tripCode,
        route_label: trip.serviceLine.name,
        offering_name:
          (trip.offeringSnapshot as { name?: string } | null)?.name ?? null,
        // Without stop times, the start of the day keeps the row sortable.
        depart_at: (
          departure ?? departureInstant(parseDate(date), null)
        ).toISOString(),
        resource_identifier: trip.resource?.identifier ?? null,
        status: trip.status.code,
        counts: {
          ...counts,
          available: Math.max(
            0,
            counts.total -
              counts.sold -
              counts.held -
              counts.blocked -
              counts.crew,
          ),
        },
        crew: withCrew
          ? crewStatus(
              trip,
              requirements.filter((r) => r.tenantId === trip.tenantId),
              (trip.tripCrews ?? []).map((c) => c.crewRoleId),
            )
          : null,
        warning: vehicleWarning(
          {
            status: trip.status.code,
            supplyMode: trip.supplyMode.code,
            resource: trip.resource,
          },
          parseDate(date),
        ),
      };
    });
    items.sort((a, b) => a.depart_at.localeCompare(b.depart_at) || a.id - b.id);

    return {
      total_trips: items.length,
      // Over every trip of the day, not only the rows returned.
      seats: {
        capacity: items.reduce((n, t) => n + t.counts.total, 0),
        sold: items.reduce((n, t) => n + t.counts.sold, 0),
        held: items.reduce((n, t) => n + t.counts.held, 0),
      },
      items: items.slice(0, MAX_TRIP_ROWS),
    };
  }

  private async sales(tenantId: bigint | undefined, date: string) {
    const scope = tenantId === undefined ? {} : { tenantId };
    const [groups, channels, currencies, latest] = await Promise.all([
      this.db.booking.groupBy({
        by: ['salesChannelId', 'currencyId'],
        where: {
          ...scope,
          createdAt: dayRange(date),
          // By code: BOOKING_STATUS has a row per product type.
          status: { code: { in: SOLD_STATUSES } },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      this.db.lookupDtl.findMany({
        where: { lookupMst: { code: 'SALES_CHANNEL' } },
        select: { id: true, code: true },
      }),
      this.db.currency.findMany({ select: { id: true, code: true } }),
      this.db.booking.findMany({
        where: scope,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LATEST_BOOKINGS,
        select: {
          id: true,
          bookingRef: true,
          totalAmount: true,
          createdAt: true,
          currency: { select: { code: true } },
          salesChannel: { select: { code: true } },
          status: { select: { code: true } },
          customerProfile: {
            select: { identity: { select: { phone: true } } },
          },
          bookingItems: {
            orderBy: { id: 'asc' },
            select: {
              tripUnit: { select: { unitLabel: true } },
              trip: {
                select: {
                  serviceLine: { select: { name: true } },
                  tripStops: {
                    orderBy: { seq: 'asc' },
                    take: 1,
                    select: { scheduledDep: true },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    const channelCode = new Map(channels.map((c) => [c.id, c.code]));
    const currencyCode = new Map(currencies.map((c) => [c.id, c.code]));
    const rows: SalesRow[] = groups.map((g) => ({
      channel: channelCode.get(g.salesChannelId)!,
      currency: currencyCode.get(g.currencyId)!,
      amount: Number(g._sum.totalAmount ?? 0),
      bookings: g._count._all,
    }));

    return {
      bookings: rows.reduce((n, r) => n + r.bookings, 0),
      revenue: revenueByCurrency(rows),
      channels: rows,
      latest: latest.map((b) => {
        const trip = b.bookingItems.find((i) => i.trip)?.trip;
        return {
          id: Number(b.id),
          booking_ref: b.bookingRef,
          phone_masked: maskPhone(b.customerProfile?.identity.phone),
          route_label: trip?.serviceLine.name ?? null,
          depart_at: trip?.tripStops[0]?.scheduledDep?.toISOString() ?? null,
          channel: b.salesChannel.code,
          seats: b.bookingItems.flatMap((i) =>
            i.tripUnit ? [i.tripUnit.unitLabel] : [],
          ),
          total: Number(b.totalAmount),
          currency: b.currency.code,
          status: b.status.code,
          created_at: b.createdAt.toISOString(),
        };
      }),
    };
  }

  private async refunds(tenantId: bigint | undefined) {
    const pending = await this.db.refund.count({
      where: {
        ...(tenantId !== undefined && { tenantId }),
        status: { code: { in: PENDING_REFUND_STATUSES } },
      },
    });
    return { pending };
  }
}
