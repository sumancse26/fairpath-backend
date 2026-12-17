import type { Prisma } from '../../../generated/prisma/client.js';
import { ruleCoversTrip, type TripContext } from './rule-scope.js';

/**
 * Applies RELEASE_ON_TIME allocation rules whose `release_at` has passed:
 * AVAILABLE seats still in the rule's pool go back to its `release_to_pool`.
 * Runs lazily when a seat map is read, so no scheduler is needed. Seats that
 * already moved are no longer in the rule's pool, so repeating it is harmless.
 * The caller holds the trip's inventory lock.
 */
export async function applyDueReleases(
  tx: Prisma.TransactionClient,
  trip: TripContext,
  now = new Date(),
): Promise<number> {
  const rules = await tx.allocationRule.findMany({
    where: {
      tenantId: trip.tenantId,
      releaseAt: { lte: now },
      releaseToPoolId: { not: null },
      allocationMode: { code: 'RELEASE_ON_TIME' },
    },
    select: {
      id: true,
      branchId: true,
      agentId: true,
      poolId: true,
      releaseToPoolId: true,
      releaseAt: true,
      scopeId: true,
      scopeType: { select: { code: true } },
    },
    orderBy: { id: 'asc' },
  });

  let released = 0;
  for (const rule of rules) {
    if (
      !rule.releaseToPoolId ||
      !ruleCoversTrip(
        { scopeCode: rule.scopeType.code, scopeId: rule.scopeId },
        trip,
      )
    ) {
      continue;
    }
    const units = await tx.tripUnit.findMany({
      where: {
        tripId: trip.id,
        poolId: rule.poolId,
        status: { code: 'AVAILABLE' },
        ...(rule.branchId !== null && { branchId: rule.branchId }),
        ...(rule.agentId !== null && { agentId: rule.agentId }),
      },
      select: { id: true },
    });
    if (units.length === 0) {
      continue;
    }
    await tx.tripUnit.updateMany({
      where: { id: { in: units.map((u) => u.id) } },
      data: {
        poolId: rule.releaseToPoolId,
        branchId: null,
        agentId: null,
        version: { increment: 1 },
      },
    });
    await tx.allocationEvent.createMany({
      data: units.map((u) => ({
        tenantId: trip.tenantId,
        tripId: trip.id,
        tripUnitId: u.id,
        actorId: null,
        fromPoolId: rule.poolId,
        toPoolId: rule.releaseToPoolId!,
        reason: `Allocation rule ${rule.id} released at ${rule.releaseAt?.toISOString()}`,
      })),
    });
    released += units.length;
  }
  return released;
}
