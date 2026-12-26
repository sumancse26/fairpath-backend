import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
  OperationsAccessService,
  type Caller,
} from '../common/operations-access.service.js';
import { freeQty, unitStatusFor } from '../common/inventory.js';
import {
  idempotencyKeySchema,
  type CreateHoldDto,
  type HoldListQuery,
} from '../dto/operations.dto.js';

/** Unpaid holds and bookings one customer may have open at once. */
const DEFAULT_MAX_OPEN_RESERVATIONS = 3;
const IDEMPOTENCY_HOURS = 24;

const HOLD_SELECT = {
  id: true,
  tenantId: true,
  tripId: true,
  profileId: true,
  staffUserId: true,
  branchId: true,
  agentId: true,
  statusId: true,
  channelId: true,
  expiresAt: true,
  createdAt: true,
} satisfies Prisma.HoldSelect;

type HoldRow = Prisma.HoldGetPayload<{ select: typeof HOLD_SELECT }>;

const SORT_FIELDS = {
  id: 'id',
  created_at: 'createdAt',
  expires_at: 'expiresAt',
};

@Injectable()
export class HoldsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
  ) {}

  /** A customer's own holds, or the tenant's holds for staff. */
  async list(
    user: AuthUser | CustomerPrincipal | undefined,
    query: HoldListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'hold.create',
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'desc',
    });
    const where: Prisma.HoldWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(caller.kind === 'customer'
        ? { profileId: caller.profileId }
        : query.profile_id !== undefined && {
            profileId: BigInt(query.profile_id),
          }),
      ...(query.trip_id !== undefined && { tripId: BigInt(query.trip_id) }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.hold.findMany({
        where,
        select: HOLD_SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.hold.count({ where }),
    ]);
    return paginated(rows.map(toHold), total, page, limit);
  }

  /** A customer's own hold with its seats and locked prices, for checkout. */
  async details(user: CustomerPrincipal, id: number) {
    const hold = await this.db.hold.findFirst({
      where: {
        id: BigInt(id),
        tenantId: user.tenantId,
        profileId: user.profileId,
      },
      select: {
        id: true,
        tenantId: true,
        tripId: true,
        expiresAt: true,
        status: { select: { code: true } },
        holdItems: {
          orderBy: { tripUnitId: 'asc' },
          select: {
            lockedPrice: true,
            currency: { select: { code: true } },
            tripUnit: {
              select: {
                unitLabel: true,
                eligibilityLock: { select: { code: true } },
              },
            },
          },
        },
      },
    });
    if (!hold) {
      throw new NotFoundException(`Hold ${id} not found`);
    }
    const expiresIn = Math.max(
      0,
      Math.floor(((hold.expiresAt?.getTime() ?? 0) - Date.now()) / 1000),
    );
    return {
      id: Number(hold.id),
      tenant_id: Number(hold.tenantId),
      trip_id: Number(hold.tripId),
      status: hold.status.code,
      expires_in: hold.status.code === 'ACTIVE' ? expiresIn : 0,
      seats: hold.holdItems.map((item) => ({
        label: item.tripUnit.unitLabel,
        price: Number(item.lockedPrice),
        currency: item.currency.code,
        eligibility: item.tripUnit.eligibilityLock?.code ?? null,
      })),
    };
  }

  /**
   * Places an atomic hold on seats of one trip. The units are read `FOR
   * UPDATE` under the trip's inventory lock, so two buyers can never hold the
   * same seat: the second gets 409. The same `Idempotency-Key` from the same
   * caller replays the first response instead of holding again.
   */
  async create(
    user: AuthUser | CustomerPrincipal | undefined,
    dto: CreateHoldDto,
    idempotencyKey: string | undefined,
    tenantHeader?: string,
  ) {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new BadRequestException(
        'Idempotency-Key header is required (8 to 50 characters)',
      );
    }
    const caller = await this.ops.resolveCaller(
      user,
      'hold.create',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const profileId = await this.holdProfile(caller, dto, tenantId);

    const unitIds = [...new Set(dto.unit_ids)].map(BigInt);
    const { maxSeats, holdMinutes: ttlMinutes } =
      await this.ops.holdLimits(tenantId);
    if (unitIds.length > maxSeats) {
      throw new UnprocessableEntityException(
        `At most ${maxSeats} seats can be held at once`,
      );
    }
    const [activeId, channelId, spanTypeId, visiblePools, statusIds] =
      await Promise.all([
        this.ops.idOf('HOLD_STATUS', 'ACTIVE'),
        this.ops.idOf('SALES_CHANNEL', caller.channelCode, 'channel'),
        this.ops.idOf('SPAN_TYPE', 'HOLD', 'span type'),
        this.ops.visiblePoolIds(caller.channelCode),
        this.ops.unitStatusIds(),
      ]);
    const owner =
      caller.kind === 'customer'
        ? `c${caller.profileId}`
        : `s${caller.staffId}`;
    const storeKey = `hold:${owner}:${key.data}`;
    const tripId = BigInt(dto.trip_id);

    return this.db.$transaction(
      async (tx) => {
        await this.ops.lock(tx, `idem:${tenantId}:${storeKey}`);
        const saved = await tx.idempotencyKey.findUnique({
          where: { tenantId_key: { tenantId, key: storeKey } },
        });
        if (saved && (!saved.expiresAt || saved.expiresAt > new Date())) {
          const replay = saved.responseBody as unknown as HoldResult;
          if (!sameHoldRequest(replay, dto.trip_id, unitIds)) {
            throw new UnprocessableEntityException(
              'This Idempotency-Key was already used for a different hold request',
            );
          }
          return replay;
        }

        if (caller.kind === 'customer') {
          await this.assertReservationQuota(tx, tenantId, caller.profileId);
        }
        await this.ops.lockTrip(tx, tripId);
        await this.ops.expireHolds(tx, tripId);

        const trip = await tx.trip.findFirst({
          where: { id: tripId, tenantId },
          select: { id: true, status: { select: { code: true } } },
        });
        if (!trip) {
          throw new NotFoundException(`Trip ${dto.trip_id} not found`);
        }
        if (trip.status.code !== 'OPEN') {
          throw new ConflictException(
            `Trip is ${trip.status.code}; seats can only be held while it is OPEN`,
          );
        }

        const units = await this.ops.lockUnits(tx, tripId, tenantId, unitIds);
        if (units.length !== unitIds.length) {
          const found = new Set(units.map((u) => u.id));
          throw new BadRequestException(
            `Invalid unit_ids: ${unitIds.filter((id) => !found.has(id)).join(', ')}`,
          );
        }
        const pools = new Set(visiblePools);
        const unavailable = units.filter(
          (u) =>
            u.statusId !== statusIds.AVAILABLE ||
            freeQty(u) < 1 ||
            !pools.has(u.poolId) ||
            (u.branchId !== null &&
              !(caller.kind === 'staff' && caller.branchId === u.branchId)),
        );
        if (unavailable.length > 0) {
          throw new ConflictException(
            `Seats not available: ${unavailable.map((u) => u.id).join(', ')}`,
          );
        }

        const stops = await tx.tripStop.findMany({
          where: { tripId },
          select: { seq: true, scheduledArr: true, scheduledDep: true },
          orderBy: { seq: 'asc' },
        });
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (first?.scheduledDep && first.scheduledDep.getTime() <= Date.now()) {
          throw new ConflictException(
            'The trip has already departed; its seats can no longer be held',
          );
        }

        const now = new Date();
        const hold = await tx.hold.create({
          data: {
            tenantId,
            tripId,
            profileId,
            staffUserId: caller.kind === 'staff' ? caller.staffId : null,
            branchId: caller.kind === 'staff' ? caller.branchId : null,
            statusId: activeId,
            channelId,
            expiresAt: new Date(now.getTime() + ttlMinutes * 60_000),
          },
          select: HOLD_SELECT,
        });
        await tx.holdItem.createMany({
          data: units.map((u) => ({
            holdId: hold.id,
            tripUnitId: u.id,
            lockedPrice: u.currentPrice,
            currencyId: u.currencyId,
          })),
        });
        if (first && last) {
          await tx.unitSpan.createMany({
            data: units.map((u) => ({
              tripUnitId: u.id,
              holdId: hold.id,
              spanTypeId,
              startStopSeq: first.seq,
              endStopSeq: last.seq,
              startTime: first.scheduledDep,
              endTime: last.scheduledArr,
            })),
          });
        }
        for (const u of units) {
          const heldQty = u.heldQty + 1;
          const code = unitStatusFor('AVAILABLE', {
            capacity: u.capacity,
            heldQty,
            soldQty: u.soldQty,
          });
          await tx.tripUnit.update({
            where: { id: u.id },
            data: {
              heldQty,
              statusId: statusIds[code],
              version: { increment: 1 },
            },
          });
        }

        const items = await tx.holdItem.findMany({
          where: { holdId: hold.id },
          orderBy: { tripUnitId: 'asc' },
        });
        const result: HoldResult = {
          hold: toHold(hold),
          items: items.map((i) => ({
            hold_id: Number(i.holdId),
            trip_unit_id: Number(i.tripUnitId),
            locked_price: Number(i.lockedPrice),
            currency_id: Number(i.currencyId),
            created_at: i.createdAt.toISOString(),
          })),
        };
        const expiresAt = new Date(
          now.getTime() + IDEMPOTENCY_HOURS * 3_600_000,
        );
        await tx.idempotencyKey.upsert({
          where: { tenantId_key: { tenantId, key: storeKey } },
          create: {
            tenantId,
            key: storeKey,
            responseStatus: 201,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
          update: {
            responseStatus: 201,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
        });
        if (caller.kind === 'staff') {
          await this.access.audit(tx, {
            tenantId,
            actorId: caller.staffId.toString(),
            action: 'CREATE',
            entity: 'HOLD',
            entityId: hold.id,
            diff: {
              trip_id: dto.trip_id,
              unit_ids: unitIds.map(Number),
            } as Prisma.InputJsonValue,
          });
        }
        return result;
      },
      { timeout: 30_000 },
    );
  }

  /**
   * Releases a hold early and gives its seats back. A customer can release
   * only their own hold. Releasing one that is already RELEASED or EXPIRED is
   * a no-op; one converted to a booking cannot be released (409).
   */
  async release(
    user: AuthUser | CustomerPrincipal | undefined,
    id: number,
    tenantHeader?: string,
  ): Promise<void> {
    const caller = await this.ops.resolveCaller(
      user,
      'hold.release',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const found = await this.db.hold.findFirst({
      where: { id: BigInt(id), tenantId },
      select: { id: true, tripId: true, profileId: true },
    });
    if (
      !found ||
      (caller.kind === 'customer' && found.profileId !== caller.profileId)
    ) {
      throw new NotFoundException(`Hold ${id} not found`);
    }

    await this.db.$transaction(async (tx) => {
      await this.ops.lockTrip(tx, found.tripId);
      const hold = await tx.hold.findUniqueOrThrow({
        where: { id: found.id },
        select: { id: true, status: { select: { code: true } } },
      });
      if (hold.status.code === 'CONVERTED') {
        throw new ConflictException(
          'Hold has been converted to a booking and cannot be released',
        );
      }
      if (hold.status.code !== 'ACTIVE') {
        return;
      }
      await this.ops.freeHoldUnits(tx, [hold.id]);
      await tx.hold.update({
        where: { id: hold.id },
        data: { statusId: await this.ops.idOf('HOLD_STATUS', 'RELEASED') },
      });
      if (caller.kind === 'staff') {
        await this.access.audit(tx, {
          tenantId,
          actorId: caller.staffId.toString(),
          action: 'UPDATE',
          entity: 'HOLD',
          entityId: hold.id,
          diff: { status: { from: 'ACTIVE', to: 'RELEASED' } },
        });
      }
    });
  }

  /**
   * Stops one customer from blocking a whole trip without paying. Locked per
   * profile: the trip lock does not cover requests for different trips.
   */
  private async assertReservationQuota(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    profileId: bigint,
  ): Promise<void> {
    await this.ops.lock(tx, `reserve:${tenantId}:${profileId}`);
    const [limit, ttlMinutes] = await Promise.all([
      this.ops.numberSetting(
        tenantId,
        'MAX_OPEN_RESERVATIONS_PER_CUSTOMER',
        DEFAULT_MAX_OPEN_RESERVATIONS,
      ),
      this.ops.numberSetting(
        tenantId,
        'BOOKING_PAYMENT_TTL_MINUTES',
        DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
      ),
    ]);
    const [holds, unpaid] = await Promise.all([
      tx.hold.count({
        where: {
          tenantId,
          profileId,
          status: { code: 'ACTIVE' },
          expiresAt: { gt: new Date() },
        },
      }),
      tx.booking.count({
        where: {
          tenantId,
          customerProfileId: profileId,
          status: { code: 'HELD' },
          createdAt: { gt: new Date(Date.now() - ttlMinutes * 60_000) },
        },
      }),
    ]);
    if (holds + unpaid >= limit) {
      throw new ConflictException(
        'You have too many unpaid reservations. Pay or release one first',
      );
    }
  }

  /** The customer profile a hold belongs to: a customer's own, or the one staff name (if any). */
  private async holdProfile(
    caller: Caller,
    dto: CreateHoldDto,
    tenantId: bigint,
  ): Promise<bigint | null> {
    if (caller.kind === 'customer') {
      if (dto.profile_id && BigInt(dto.profile_id) !== caller.profileId) {
        throw new ForbiddenException('profile_id must be your own profile');
      }
      return caller.profileId;
    }
    if (!dto.profile_id) {
      return null;
    }
    const profile = await this.db.customerProfile.findFirst({
      where: { id: BigInt(dto.profile_id), tenantId },
      select: { id: true },
    });
    if (!profile) {
      throw new BadRequestException(`Invalid profile_id: ${dto.profile_id}`);
    }
    return profile.id;
  }
}

/** Whether a saved hold response answers this same trip and set of seats. */
export function sameHoldRequest(
  saved: HoldResult,
  tripId: number,
  unitIds: bigint[],
): boolean {
  const savedUnits = saved.items
    .map((i) => i.trip_unit_id)
    .sort((a, b) => a - b);
  const wanted = [...new Set(unitIds.map(Number))].sort((a, b) => a - b);
  return (
    saved.hold.trip_id === tripId &&
    savedUnits.length === wanted.length &&
    savedUnits.every((id, i) => id === wanted[i])
  );
}

export interface HoldResult {
  hold: ReturnType<typeof toHold>;
  items: {
    hold_id: number;
    trip_unit_id: number;
    locked_price: number;
    currency_id: number;
    created_at: string;
  }[];
}

export function toHold(h: HoldRow) {
  return {
    id: Number(h.id),
    tenant_id: Number(h.tenantId),
    trip_id: Number(h.tripId),
    profile_id: h.profileId === null ? null : Number(h.profileId),
    staff_user_id: h.staffUserId === null ? null : Number(h.staffUserId),
    branch_id: h.branchId === null ? null : Number(h.branchId),
    agent_id: h.agentId === null ? null : Number(h.agentId),
    status_id: Number(h.statusId),
    channel_id: Number(h.channelId),
    expires_at: h.expiresAt ? h.expiresAt.toISOString() : null,
    created_at: h.createdAt.toISOString(),
  };
}
