import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PRE_DEPARTURE_STATUSES } from '../trips/trip-status.js';

export interface MoveUnitsParams {
  tenantId: bigint;
  tripId: bigint;
  unitIds: bigint[];
  toPoolId: bigint;
  /** Staff user who asked for the move; null when the system moves seats. */
  actorId: bigint | null;
  reason: string | null;
}

/** Serialises everything that changes a trip's seat inventory. */
export async function lockTripInventory(
  tx: Prisma.TransactionClient,
  tripId: bigint,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`trip-inventory:${tripId}`}, 0))`;
}

/**
 * Moves AVAILABLE seats of one trip into another inventory pool and records
 * an allocation event for each. Used by `POST /allocation/move-units` and,
 * once a checker approves it, by the approval flow, so it needs only a
 * transaction.
 */
export async function moveUnitsInTx(
  tx: Prisma.TransactionClient,
  p: MoveUnitsParams,
) {
  await lockTripInventory(tx, p.tripId);

  const trip = await tx.trip.findFirst({
    where: { id: p.tripId, tenantId: p.tenantId },
    select: { id: true, status: { select: { code: true } } },
  });
  if (!trip) {
    throw new NotFoundException(`Trip ${p.tripId} not found`);
  }
  if (!PRE_DEPARTURE_STATUSES.has(trip.status.code)) {
    throw new ConflictException(
      `Trip is ${trip.status.code}; seats can only move before departure`,
    );
  }

  const wanted = [...new Set(p.unitIds)];
  const units = await tx.tripUnit.findMany({
    where: { id: { in: wanted }, tripId: p.tripId, tenantId: p.tenantId },
    select: {
      id: true,
      poolId: true,
      heldQty: true,
      soldQty: true,
      status: { select: { code: true } },
    },
    orderBy: { id: 'asc' },
  });
  if (units.length !== wanted.length) {
    const known = new Set(units.map((u) => u.id));
    throw new NotFoundException(
      `Trip units not found on this trip: ${wanted.filter((id) => !known.has(id)).join(', ')}`,
    );
  }
  // A multi-place unit (standing zone, berth) stays AVAILABLE while partly
  // held or sold; moving it would pull those places out of their pool.
  const notFree = units.filter(
    (u) => u.status.code !== 'AVAILABLE' || u.heldQty > 0 || u.soldQty > 0,
  );
  if (notFree.length > 0) {
    throw new ConflictException(
      `Only AVAILABLE seats with nothing held or sold can move; not available: ${notFree.map((u) => u.id).join(', ')}`,
    );
  }
  const already = units.filter((u) => u.poolId === p.toPoolId);
  if (already.length > 0) {
    throw new UnprocessableEntityException(
      `Already in that pool: ${already.map((u) => u.id).join(', ')}`,
    );
  }

  await tx.tripUnit.updateMany({
    where: { id: { in: units.map((u) => u.id) } },
    // A seat set aside for a branch or agent by a quota stops being theirs
    // once it moves, as when a timed release moves it.
    data: {
      poolId: p.toPoolId,
      branchId: null,
      agentId: null,
      version: { increment: 1 },
    },
  });
  return tx.allocationEvent.createManyAndReturn({
    data: units.map((u) => ({
      tenantId: p.tenantId,
      tripId: p.tripId,
      tripUnitId: u.id,
      actorId: p.actorId,
      fromPoolId: u.poolId,
      toPoolId: p.toPoolId,
      reason: p.reason,
    })),
    select: EVENT_SELECT,
  });
}

export const EVENT_SELECT = {
  id: true,
  tenantId: true,
  tripId: true,
  tripUnitId: true,
  actorId: true,
  fromPoolId: true,
  toPoolId: true,
  reason: true,
  createdAt: true,
} satisfies Prisma.AllocationEventSelect;

export type EventRow = Prisma.AllocationEventGetPayload<{
  select: typeof EVENT_SELECT;
}>;

export function toAllocationEvent(e: EventRow) {
  return {
    id: Number(e.id),
    tenant_id: Number(e.tenantId),
    trip_id: Number(e.tripId),
    trip_unit_id: Number(e.tripUnitId),
    actor_id: e.actorId === null ? null : Number(e.actorId),
    from_pool_id: Number(e.fromPoolId),
    to_pool_id: Number(e.toPoolId),
    reason: e.reason,
    created_at: e.createdAt.toISOString(),
  };
}
