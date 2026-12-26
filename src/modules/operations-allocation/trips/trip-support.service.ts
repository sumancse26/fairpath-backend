import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { SELLABLE_CELL_TYPES } from '../../catalog/layout-templates/layout-validation.js';
import { applyDueReleases } from '../allocation/due-releases.js';
import { OperationsAccessService } from '../common/operations-access.service.js';
import {
  TRIP_SELECT,
  TRIP_WITH_LAYOUT,
  freeQty,
  stopSpan,
  tripContext,
  type Caller,
  type TripRow,
} from './trip-shared.js';
import {
  buildUnitDrafts,
  type LayoutPartInput,
  type UnitDraft,
} from './trip-generation.js';

@Injectable()
export class TripSupportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
  ) {}

  async findTrip(
    id: bigint,
    tenantId: bigint | undefined,
    withLayout: boolean,
  ): Promise<TripRow> {
    const row = await this.db.trip.findFirst({
      where: { id, ...(tenantId !== undefined && { tenantId }) },
      select: withLayout ? TRIP_WITH_LAYOUT : TRIP_SELECT,
    });
    if (!row) {
      throw new NotFoundException(`Trip ${id} not found`);
    }
    return row as TripRow;
  }

  /** Pool restriction for a seat read: a customer's channel pools, else staff's optional pool. */
  async poolFilter(
    caller: Caller,
    poolId: number | undefined,
  ): Promise<Prisma.TripUnitWhereInput> {
    if (caller.kind === 'customer') {
      return {
        poolId: { in: await this.ops.visiblePoolIds(caller.channelCode) },
      };
    }
    return poolId === undefined ? {} : { poolId: BigInt(poolId) };
  }

  /**
   * Seats the caller could actually hold (same rules as `POST /holds`): the
   * pools of their channel, and no seat set aside for another branch.
   */
  async holdableFilter(caller: Caller): Promise<Prisma.TripUnitWhereInput> {
    const pools = await this.ops.visiblePoolIds(caller.channelCode);
    const branchId = caller.kind === 'staff' ? caller.branchId : null;
    return {
      poolId: { in: pools },
      OR: [{ branchId: null }, ...(branchId !== null ? [{ branchId }] : [])],
    };
  }

  /** Free seats and the lowest fare per trip, counting only seats the caller could hold. */
  async seatStats(tripIds: bigint[], caller: Caller) {
    const stats = new Map<
      bigint,
      { seats: number; priceFrom: bigint | null; currencyId: bigint }
    >();
    if (tripIds.length === 0) {
      return stats;
    }
    const sums = await this.db.tripUnit.groupBy({
      by: ['tripId', 'currencyId'],
      where: {
        tripId: { in: tripIds },
        status: { code: 'AVAILABLE' },
        ...(await this.holdableFilter(caller)),
      },
      _sum: { capacity: true, heldQty: true, soldQty: true },
      _min: { currentPrice: true },
    });
    for (const s of sums) {
      const before = stats.get(s.tripId);
      const price = s._min.currentPrice;
      const lower =
        before?.priceFrom != null &&
        (price == null || before.priceFrom < price);
      stats.set(s.tripId, {
        seats:
          (before?.seats ?? 0) +
          freeQty({
            capacity: s._sum.capacity ?? 0,
            heldQty: s._sum.heldQty ?? 0,
            soldQty: s._sum.soldQty ?? 0,
          }),
        priceFrom: lower ? before.priceFrom : price,
        currencyId: lower ? before.currencyId : s.currencyId,
      });
    }
    return stats;
  }

  /** Expires holds and applies due quota releases on trips that need it. */
  async settleTrips(
    trips: {
      id: bigint;
      tenantId: bigint;
      productTypeId: bigint;
      serviceLineId: bigint;
      resourceId: bigint | null;
      offeringSnapshot: Prisma.JsonValue | null;
    }[],
  ): Promise<void> {
    if (trips.length === 0) {
      return;
    }
    const stale = await this.ops.hasStaleHolds(trips.map((t) => t.id));
    const due = await this.db.allocationRule.count({
      where: {
        tenantId: { in: [...new Set(trips.map((t) => t.tenantId))] },
        releaseAt: { lte: new Date() },
        releaseToPoolId: { not: null },
        allocationMode: { code: 'RELEASE_ON_TIME' },
      },
    });
    if (!stale && due === 0) {
      return;
    }
    for (const trip of trips) {
      await this.db.$transaction(async (tx) => {
        await this.ops.lockTrip(tx, trip.id);
        await this.ops.expireHolds(tx, trip.id);
        await applyDueReleases(tx, tripContext(trip));
      });
    }
  }

  /**
   * Loads what a trip needs from a resource: it must be ACTIVE and of the
   * product type, with at least one part whose layout is PUBLISHED. Cells are
   * read in their own query (nested `BigInt[]` columns crash Prisma's mapper).
   */
  async loadResourceLayout(
    tenantId: bigint,
    resourceId: bigint,
    productTypeId: bigint,
  ) {
    const resource = await this.db.resource.findFirst({
      where: { id: resourceId, tenantId },
      select: {
        id: true,
        productTypeId: true,
        offeringId: true,
        status: { select: { code: true } },
      },
    });
    if (!resource) {
      throw new BadRequestException(`Invalid resource_id: ${resourceId}`);
    }
    if (resource.productTypeId !== productTypeId) {
      throw new UnprocessableEntityException(
        'Resource belongs to a different product type',
      );
    }
    if (resource.status.code !== 'ACTIVE') {
      throw new UnprocessableEntityException(
        `Resource is ${resource.status.code}; only an ACTIVE resource can run a trip`,
      );
    }
    const parts = await this.db.resourcePart.findMany({
      where: { resourceId },
      select: {
        partNo: true,
        name: true,
        layoutId: true,
        layout: {
          select: {
            version: true,
            totalCapacity: true,
            status: { select: { code: true } },
          },
        },
      },
      orderBy: { partNo: 'asc' },
    });
    if (parts.length === 0) {
      // No API attaches layouts to resources yet, so a resource without parts
      // uses the newest PUBLISHED layout template of its own offering.
      const template = await this.db.layoutTemplate.findFirst({
        where: {
          tenantId,
          offeringId: resource.offeringId,
          status: { code: 'PUBLISHED' },
        },
        orderBy: { id: 'desc' },
        select: {
          id: true,
          name: true,
          version: true,
          totalCapacity: true,
          status: { select: { code: true } },
        },
      });
      if (!template) {
        throw new UnprocessableEntityException(
          'The resource has no seat layout and its offering has no PUBLISHED layout template',
        );
      }
      parts.push({
        partNo: 1,
        name: template.name,
        layoutId: template.id,
        layout: {
          version: template.version,
          totalCapacity: template.totalCapacity,
          status: template.status,
        },
      });
    }
    const draft = parts.find((p) => p.layout.status.code !== 'PUBLISHED');
    if (draft) {
      throw new UnprocessableEntityException(
        `Layout ${draft.layoutId} is ${draft.layout.status.code}; publish it first`,
      );
    }
    const cells = await this.db.layoutCell.findMany({
      where: { layoutId: { in: parts.map((p) => p.layoutId) } },
      select: {
        id: true,
        layoutId: true,
        parentCellId: true,
        rowIndex: true,
        colIndex: true,
        label: true,
        cellTypeId: true,
        unitTypeId: true,
        positionId: true,
        capacity: true,
      },
      orderBy: { id: 'asc' },
    });
    const typeIds = [...new Set(cells.map((c) => c.cellTypeId))];
    const codes = await this.ops.codesOf(typeIds);
    const sellable = new Set(
      typeIds.filter((id) => SELLABLE_CELL_TYPES.has(codes.get(id) ?? '')),
    );

    const layoutParts: LayoutPartInput[] = parts.map((p) => ({
      partNo: p.partNo,
      name: p.name,
      layoutId: p.layoutId,
      layoutVersion: p.layout.version,
      cells: cells.filter((c) => c.layoutId === p.layoutId),
    }));
    return {
      resource,
      drafts: buildUnitDrafts(layoutParts, sellable),
      snapshot: {
        resource_id: Number(resourceId),
        parts: layoutParts.map((p) => ({
          part_no: p.partNo,
          name: p.name,
          layout_id: Number(p.layoutId),
          layout_version: p.layoutVersion,
          cells: p.cells.map((c) => ({
            id: Number(c.id),
            parent_cell_id:
              c.parentCellId === null ? null : Number(c.parentCellId),
            row_index: c.rowIndex,
            col_index: c.colIndex,
            label: c.label,
            cell_type_id: Number(c.cellTypeId),
            unit_type_id: Number(c.unitTypeId),
            position_id: Number(c.positionId),
            capacity: c.capacity,
          })),
        })),
      },
    };
  }

  /** The new resource must not already run another live trip that overlaps this one in time. */
  async assertResourceFree(
    trip: {
      id: bigint;
      departureDate: Date | null;
      tripStops: { scheduledArr: Date | null; scheduledDep: Date | null }[];
    },
    resourceId: bigint,
    tenantId: bigint,
  ): Promise<void> {
    const span = stopSpan(trip.tripStops);
    const others = await this.db.trip.findMany({
      where: {
        tenantId,
        resourceId,
        id: { not: trip.id },
        // Overnight trips can overlap one from the day before or after.
        ...(trip.departureDate && {
          departureDate: {
            gte: new Date(trip.departureDate.getTime() - 86_400_000),
            lte: new Date(trip.departureDate.getTime() + 86_400_000),
          },
        }),
        status: { code: { notIn: ['CANCELLED', 'COMPLETED'] } },
      },
      select: {
        id: true,
        tripCode: true,
        departureDate: true,
        tripStops: { select: { scheduledArr: true, scheduledDep: true } },
      },
    });
    for (const other of others) {
      const o = stopSpan(other.tripStops);
      // Without times on both sides, only the same date counts as a clash.
      const overlaps =
        span && o
          ? span.start < o.end && o.start < span.end
          : other.departureDate?.getTime() === trip.departureDate?.getTime();
      if (overlaps) {
        throw new ConflictException(
          `Resource ${resourceId} is already on trip ${other.tripCode} at that time`,
        );
      }
    }
  }

  /** Creates one unit per draft and links child units to their parents; returns the new rows. */
  async createUnits(
    tx: Prisma.TransactionClient,
    p: {
      tenantId: bigint;
      tripId: bigint;
      drafts: UnitDraft[];
      statusId: bigint;
      poolId: bigint;
      price: bigint;
      currencyId: bigint;
    },
  ) {
    await tx.tripUnit.createMany({
      data: p.drafts.map((d) => ({
        tenantId: p.tenantId,
        tripId: p.tripId,
        unitLabel: d.label,
        cellTypeId: d.cellTypeId,
        unitTypeId: d.unitTypeId,
        statusId: p.statusId,
        poolId: p.poolId,
        basePrice: p.price,
        currentPrice: p.price,
        currencyId: p.currencyId,
        capacity: d.capacity,
        attributes: { ...d.attributes, cell_id: Number(d.cellId) },
      })),
    });
    const units = await tx.tripUnit.findMany({
      where: { tripId: p.tripId },
      select: { id: true, unitLabel: true, unitTypeId: true, poolId: true },
      orderBy: { id: 'asc' },
    });
    const idByLabel = new Map(
      units.map((u) => [u.unitLabel.toLowerCase(), u.id]),
    );
    const cellLabel = new Map(p.drafts.map((d) => [d.cellId, d.label]));
    for (const d of p.drafts) {
      if (d.parentCellId === null) {
        continue;
      }
      const parent = idByLabel.get(
        (cellLabel.get(d.parentCellId) ?? '').toLowerCase(),
      );
      const child = idByLabel.get(d.label.toLowerCase());
      if (parent && child) {
        await tx.tripUnit.update({
          where: { id: child },
          data: { parentUnitId: parent },
        });
      }
    }
    return units;
  }
}
