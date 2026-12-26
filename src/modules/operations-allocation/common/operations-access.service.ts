import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  isCustomerPrincipal,
  type CustomerPrincipal,
} from '../../customers-integration/customer-auth/customer-auth.constants.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { lockTripInventory } from '../allocation/move-units.js';
import {
  CHANNEL_POOLS,
  UNIT_STATUS,
  unitStatusFor,
  type UnitStatusCode,
} from './inventory.js';

type Tx = Prisma.TransactionClient;

export const DEFAULT_BOOKING_PAYMENT_TTL_MINUTES = 15;

/** The authenticated caller of a Cluster E route, customer or staff. */
export type Caller =
  | {
      kind: 'customer';
      tenantId: bigint;
      profileId: bigint;
      channelCode: string;
    }
  | {
      kind: 'staff';
      tenantId: bigint | undefined;
      user: AuthUser;
      staffId: bigint;
      branchId: bigint | null;
      channelCode: string;
    };

/** A unit row read `FOR UPDATE`. */
export interface LockedUnit {
  id: bigint;
  statusId: bigint;
  poolId: bigint;
  branchId: bigint | null;
  agentId: bigint | null;
  capacity: number;
  heldQty: number;
  soldQty: number;
  currentPrice: bigint;
  currencyId: bigint;
}

/** Lookup, locking and inventory helpers shared by the Cluster E services. */
@Injectable()
export class OperationsAccessService {
  private readonly logger = new Logger(OperationsAccessService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
  ) {}

  // ------------------------------------------------------------- caller

  /**
   * Who is calling and which tenant they act on. A customer is pinned to the
   * tenant of their token and sells through the marketplace channel; staff need
   * `permission` and, as a super admin, may omit the tenant when `required` is
   * false.
   */
  async resolveCaller(
    user: AuthUser | CustomerPrincipal | undefined,
    permission: string,
    tenantHeader: string | undefined,
    required: boolean,
  ): Promise<Caller> {
    if (isCustomerPrincipal(user)) {
      return {
        kind: 'customer',
        tenantId: user.tenantId,
        profileId: user.profileId,
        channelCode: 'MARKETPLACE',
      };
    }
    const tenantId = await this.tenantAccess.resolve(
      user,
      permission,
      tenantHeader,
      required,
    );
    return {
      kind: 'staff',
      tenantId,
      user: user!,
      staffId: BigInt(user!.id),
      branchId: user!.branchId ? BigInt(user!.branchId) : null,
      channelCode: 'COUNTER',
    };
  }

  // ------------------------------------------------------------- lookups

  /** The active value `id` of lookup group `group`; a 400 naming `field` otherwise. */
  async assertLookup(
    id: number | bigint,
    group: string,
    field: string,
  ): Promise<{ id: bigint; code: string }> {
    const row = await this.db.lookupDtl.findFirst({
      where: { id: BigInt(id), isActive: true, lookupMst: { code: group } },
      select: { id: true, code: true },
    });
    if (!row) {
      throw new BadRequestException(`Invalid ${field}: ${id}`);
    }
    return row;
  }

  /** Same, for several ids of one group; returns them in input order. */
  async assertLookups(
    ids: number[],
    group: string,
    field: string,
  ): Promise<{ id: bigint; code: string }[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return [];
    }
    const rows = await this.db.lookupDtl.findMany({
      where: {
        id: { in: unique.map(BigInt) },
        isActive: true,
        lookupMst: { code: group },
      },
      select: { id: true, code: true },
    });
    const known = new Set(rows.map((r) => Number(r.id)));
    const bad = unique.filter((id) => !known.has(id));
    if (bad.length > 0) {
      throw new BadRequestException(`Invalid ${field}: ${bad.join(', ')}`);
    }
    return rows;
  }

  /** Codes of lookup ids (any group). */
  codesOf(ids: bigint[]): Promise<Map<bigint, string>> {
    return this.lookups.codesOf(ids);
  }

  idOf(group: string, code: string, field = 'status'): Promise<bigint> {
    return this.lookups.idOf(group, code, field);
  }

  /** Ids of every unit status, keyed by code. */
  async unitStatusIds(): Promise<Record<UnitStatusCode, bigint>> {
    const codes = Object.values(UNIT_STATUS);
    const ids = await this.lookups.idsOf(
      'TRIP_UNIT_STATUS',
      codes,
      'unit status',
    );
    return Object.fromEntries(codes.map((c, i) => [c, ids[i]!])) as Record<
      UnitStatusCode,
      bigint
    >;
  }

  /** Pool ids a sales channel may sell from. */
  async visiblePoolIds(channelCode: string): Promise<bigint[]> {
    const codes = CHANNEL_POOLS[channelCode] ?? ['SHARED'];
    return this.lookups.idsOf('ALLOCATION_POOL', [...codes], 'pool');
  }

  // ------------------------------------------------------------- settings

  /** How many seats one hold may take and how long it lasts. */
  async holdLimits(tenantId: bigint) {
    const [maxSeats, holdMinutes] = await Promise.all([
      this.numberSetting(tenantId, 'MAX_SEATS_PER_BOOKING', 4),
      this.numberSetting(tenantId, 'HOLD_TTL_MINUTES', 10),
    ]);
    return { maxSeats, holdMinutes };
  }

  /** A numeric tenant setting (scope TENANT), or `fallback` when unset or not a number. */
  async numberSetting(
    tenantId: bigint,
    key: string,
    fallback: number,
  ): Promise<number> {
    const row = await this.db.tenantSetting.findFirst({
      where: { tenantId, key, scopeType: { code: 'TENANT' } },
      select: { value: true },
    });
    const n = Number(row?.value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  // ------------------------------------------------------------- locking

  lock(tx: Tx, key: string): Promise<unknown> {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  lockTrip(tx: Tx, tripId: bigint): Promise<void> {
    return lockTripInventory(tx, tripId);
  }

  /** Reads the units `FOR UPDATE`, in id order; only those of this trip and tenant come back. */
  lockUnits(
    tx: Tx,
    tripId: bigint,
    tenantId: bigint,
    ids: bigint[],
  ): Promise<LockedUnit[]> {
    return tx.$queryRaw<LockedUnit[]>`
      SELECT id,
             status_id AS "statusId",
             pool_id AS "poolId",
             branch_id AS "branchId",
             agent_id AS "agentId",
             capacity,
             held_qty AS "heldQty",
             sold_qty AS "soldQty",
             current_price AS "currentPrice",
             currency_id AS "currencyId"
      FROM trip_unit
      WHERE trip_id = ${tripId} AND tenant_id = ${tenantId}
        AND id IN (${Prisma.join(ids)})
      ORDER BY id
      FOR UPDATE`;
  }

  // ------------------------------------------------------------- holds

  /** Whether any ACTIVE hold on these trips has passed its expiry. */
  async hasStaleHolds(tripIds: bigint[]): Promise<boolean> {
    if (tripIds.length === 0) {
      return false;
    }
    const activeId = await this.idOf('HOLD_STATUS', 'ACTIVE');
    const stale = await this.db.hold.count({
      where: {
        tripId: { in: tripIds },
        statusId: activeId,
        expiresAt: { lt: new Date() },
      },
    });
    return stale > 0;
  }

  /**
   * Expires ACTIVE holds of a trip past their `expires_at` and frees their
   * seats. Runs lazily inside request transactions (there is no scheduler).
   * The caller must already hold the trip's inventory lock.
   */
  async expireHolds(tx: Tx, tripId: bigint): Promise<number> {
    const [activeId, expiredId] = await Promise.all([
      this.idOf('HOLD_STATUS', 'ACTIVE'),
      this.idOf('HOLD_STATUS', 'EXPIRED'),
    ]);
    await this.expireUnpaidBookings(tx, tripId);
    const stale = await tx.hold.findMany({
      where: { tripId, statusId: activeId, expiresAt: { lt: new Date() } },
      select: { id: true },
    });
    if (stale.length === 0) {
      return 0;
    }
    const ids = stale.map((h) => h.id);
    await this.freeHoldUnits(tx, ids);
    await tx.hold.updateMany({
      where: { id: { in: ids } },
      data: { statusId: expiredId },
    });
    return ids.length;
  }

  /** Gives the seats of these holds back and deletes the holds' time spans. */
  async freeHoldUnits(tx: Tx, holdIds: bigint[]): Promise<void> {
    if (holdIds.length === 0) {
      return;
    }
    const items = await tx.holdItem.findMany({
      where: { holdId: { in: holdIds } },
      select: { tripUnitId: true },
    });
    const counts = new Map<bigint, number>();
    for (const item of items) {
      counts.set(item.tripUnitId, (counts.get(item.tripUnitId) ?? 0) + 1);
    }
    await this.releaseHeldUnits(tx, counts);
    await tx.unitSpan.deleteMany({ where: { holdId: { in: holdIds } } });
  }

  /** Lowers `held_qty` of each unit by its count and re-derives the unit status. */
  releaseHeldUnits(tx: Tx, counts: Map<bigint, number>): Promise<void> {
    return this.adjustUnits(tx, counts, -1, 0, false);
  }

  /** Turns held seats into sold seats (payment captured). 409 if a unit is not held that much. */
  moveHeldToSold(tx: Tx, counts: Map<bigint, number>): Promise<void> {
    return this.adjustUnits(tx, counts, -1, 1, true);
  }

  /** Gives sold seats back (booking cancelled after payment). */
  releaseSoldUnits(tx: Tx, counts: Map<bigint, number>): Promise<void> {
    return this.adjustUnits(tx, counts, 0, -1, false);
  }

  /**
   * Adds `count * heldDelta` to `held_qty` and `count * soldDelta` to
   * `sold_qty` of each unit (read FOR UPDATE, in id order) and re-derives the
   * status. A count below zero is clamped, or a 409 when `strict`.
   */
  private async adjustUnits(
    tx: Tx,
    counts: Map<bigint, number>,
    heldDelta: number,
    soldDelta: number,
    strict: boolean,
  ): Promise<void> {
    const unitIds = [...counts.keys()].sort((a, b) => (a < b ? -1 : 1));
    if (unitIds.length === 0) {
      return;
    }
    const [statusIds, rows] = await Promise.all([
      this.unitStatusIds(),
      tx.$queryRaw<
        {
          id: bigint;
          statusId: bigint;
          capacity: number;
          heldQty: number;
          soldQty: number;
        }[]
      >`SELECT id, status_id AS "statusId", capacity,
               held_qty AS "heldQty", sold_qty AS "soldQty"
        FROM trip_unit WHERE id IN (${Prisma.join(unitIds)})
        ORDER BY id FOR UPDATE`,
    ]);
    const codeOf = new Map(
      Object.entries(statusIds).map(([code, id]) => [id, code]),
    );
    for (const row of rows) {
      const n = counts.get(row.id) ?? 0;
      const rawHeld = row.heldQty + heldDelta * n;
      const rawSold = row.soldQty + soldDelta * n;
      if (strict && (rawHeld < 0 || rawSold < 0)) {
        throw new ConflictException(
          `Seat ${row.id} is no longer held for this booking`,
        );
      }
      const heldQty = Math.max(0, rawHeld);
      const soldQty = Math.max(0, rawSold);
      const code = unitStatusFor(codeOf.get(row.statusId) ?? 'AVAILABLE', {
        capacity: row.capacity,
        heldQty,
        soldQty,
      });
      await tx.tripUnit.update({
        where: { id: row.id },
        data: {
          heldQty,
          soldQty,
          statusId: statusIds[code],
          version: { increment: 1 },
        },
      });
    }
  }

  /**
   * Expires bookings of this trip that stayed unpaid (status HELD) past the
   * tenant's `BOOKING_PAYMENT_TTL_MINUTES` and gives their seats back. The
   * caller must already hold the trip's inventory lock.
   */
  async expireUnpaidBookings(tx: Tx, tripId: bigint): Promise<number> {
    const trip = await tx.trip.findUnique({
      where: { id: tripId },
      select: { tenantId: true },
    });
    if (!trip) {
      return 0;
    }
    const ttl = await this.numberSetting(
      trip.tenantId,
      'BOOKING_PAYMENT_TTL_MINUTES',
      DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
    );
    const [heldId, expiredId, activeItemId, cancelledItemId] =
      await Promise.all([
        this.idOf('BOOKING_STATUS', 'HELD'),
        this.idOf('BOOKING_STATUS', 'EXPIRED'),
        this.idOf('BOOKING_ITEM_STATUS', 'ACTIVE'),
        this.idOf('BOOKING_ITEM_STATUS', 'CANCELLED'),
      ]);
    const stale = await tx.booking.findMany({
      where: {
        tenantId: trip.tenantId,
        statusId: heldId,
        createdAt: { lt: new Date(Date.now() - ttl * 60_000) },
        bookingItems: { some: { tripId } },
      },
      select: { id: true },
    });
    if (stale.length === 0) {
      return 0;
    }
    const bookingIds = stale.map((b) => b.id);
    const items = await tx.bookingItem.findMany({
      where: { bookingId: { in: bookingIds }, statusId: activeItemId },
      select: { id: true, tripUnitId: true },
    });
    const counts = new Map<bigint, number>();
    for (const item of items) {
      if (item.tripUnitId !== null) {
        counts.set(item.tripUnitId, (counts.get(item.tripUnitId) ?? 0) + 1);
      }
    }
    await this.releaseHeldUnits(tx, counts);
    const itemIds = items.map((i) => i.id);
    await tx.unitSpan.deleteMany({ where: { bookingItemId: { in: itemIds } } });
    await tx.bookingItem.updateMany({
      where: { id: { in: itemIds } },
      data: { statusId: cancelledItemId },
    });
    await tx.booking.updateMany({
      where: { id: { in: bookingIds } },
      data: { statusId: expiredId },
    });
    // Nothing was paid, so a promo used on these bookings can be used again.
    await tx.promoRedemption.deleteMany({
      where: { bookingId: { in: bookingIds } },
    });
    return bookingIds.length;
  }

  // ------------------------------------------------------------- trips

  /** Appends to the trip change log. */
  async logTripChange(
    tx: Tx,
    entry: {
      tenantId: bigint;
      tripId: bigint;
      actorId: bigint | null;
      changeType: string;
      oldValue?: string | null;
      newValue?: string | null;
    },
  ): Promise<void> {
    await tx.tripChange.create({
      data: {
        tenantId: entry.tenantId,
        tripId: entry.tripId,
        actorId: entry.actorId,
        changeTypeId: await this.idOf(
          'TRIP_CHANGE_TYPE',
          entry.changeType,
          'change type',
        ),
        oldValue: entry.oldValue ?? null,
        newValue: entry.newValue ?? null,
      },
    });
  }

  /**
   * Queues a notification for the event pipeline. An event type that is not
   * seeded yet is skipped with a warning instead of failing the operation.
   */
  async writeOutbox(
    tx: Tx,
    entry: {
      tenantId: bigint;
      eventCode: string;
      /** EVENT_TOPIC code; defaults to TRIP. */
      topicCode?: string;
      payload: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    const eventType = await this.db.lookupDtl.findFirst({
      where: {
        code: entry.eventCode,
        isActive: true,
        lookupMst: { code: 'EVENT_TYPE' },
      },
      select: { id: true },
    });
    if (!eventType) {
      this.logger.warn(`EVENT_TYPE ${entry.eventCode} is not seeded; skipped`);
      return;
    }
    const [topicId, statusId] = await Promise.all([
      this.idOf('EVENT_TOPIC', entry.topicCode ?? 'TRIP', 'topic'),
      this.idOf('OUTBOX_STATUS', 'PENDING'),
    ]);
    await tx.outboxEvent.create({
      data: {
        tenantId: entry.tenantId,
        topicId,
        eventTypeId: eventType.id,
        payload: entry.payload,
        statusId,
      },
    });
  }
}
