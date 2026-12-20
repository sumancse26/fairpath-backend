import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { unitStatusFor } from '../common/inventory.js';
import { OperationsAccessService } from '../common/operations-access.service.js';
import type { SwapResourceDto } from '../dto/operations.dto.js';
import { PRE_DEPARTURE_STATUSES } from '../trips/trip-status.js';
import { planSwap } from '../trips/trip-swap.js';
import { TRIP_SELECT, UNIT_SELECT, toTrip } from '../trips/trip-shared.js';
import { TripSupportService } from '../trips/trip-support.service.js';

@Injectable()
export class SwapService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly support: TripSupportService,
  ) {}

  /**
   * Emergency vehicle swap: moves the trip to another resource and re-maps its
   * seats onto the new layout, keeping what is held or sold wherever it fits
   * (see `planSwap`). Fails with 409, changing nothing, if a held or sold seat
   * has nowhere to go.
   */
  async swapResource(
    user: AuthUser | undefined,
    id: number,
    dto: SwapResourceDto,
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
    const tripId = BigInt(id);
    const newResourceId = BigInt(dto.new_resource_id);

    const current = await this.db.trip.findFirst({
      where: { id: tripId, tenantId },
      select: {
        ...TRIP_SELECT,
        status: { select: { code: true } },
        tripStops: {
          select: { scheduledArr: true, scheduledDep: true },
        },
      },
    });
    if (!current) {
      throw new NotFoundException(`Trip ${id} not found`);
    }
    if (!PRE_DEPARTURE_STATUSES.has(current.status.code)) {
      throw new ConflictException(
        `Trip is ${current.status.code}; the vehicle can only be swapped before departure`,
      );
    }
    if (current.resourceId === newResourceId) {
      throw new UnprocessableEntityException(
        'The trip already uses this resource',
      );
    }
    const layout = await this.support.loadResourceLayout(
      tenantId,
      newResourceId,
      current.productTypeId,
    );
    await this.support.assertResourceFree(current, newResourceId, tenantId);

    const statusIds = await this.ops.unitStatusIds();
    const blockedId = statusIds.BLOCKED;

    return this.db.$transaction(
      async (tx) => {
        await this.ops.lockTrip(tx, tripId);
        // Two swaps must not both claim the same vehicle, and the trip may
        // have changed since it was read above: check again under the locks.
        await this.ops.lock(tx, `resource:${tenantId}:${newResourceId}`);
        const locked = await tx.trip.findUniqueOrThrow({
          where: { id: tripId },
          select: {
            id: true,
            resourceId: true,
            departureDate: true,
            status: { select: { code: true } },
            tripStops: { select: { scheduledArr: true, scheduledDep: true } },
          },
        });
        if (!PRE_DEPARTURE_STATUSES.has(locked.status.code)) {
          throw new ConflictException(
            `Trip is ${locked.status.code}; the vehicle can only be swapped before departure`,
          );
        }
        if (locked.resourceId === newResourceId) {
          throw new UnprocessableEntityException(
            'The trip already uses this resource',
          );
        }
        await this.support.assertResourceFree(locked, newResourceId, tenantId);
        await this.ops.expireHolds(tx, tripId);

        const oldUnits = await tx.tripUnit.findMany({
          where: { tripId },
          select: UNIT_SELECT,
          orderBy: { id: 'asc' },
        });
        const unitIds = oldUnits.map((u) => u.id);
        const [holdRefs, bookingRefs, spanRefs, eventRefs] = await Promise.all([
          tx.holdItem.findMany({
            where: { tripUnitId: { in: unitIds } },
            select: { tripUnitId: true },
            distinct: ['tripUnitId'],
          }),
          tx.bookingItem.findMany({
            where: { tripUnitId: { in: unitIds } },
            select: { tripUnitId: true },
            distinct: ['tripUnitId'],
          }),
          tx.unitSpan.findMany({
            where: { tripUnitId: { in: unitIds } },
            select: { tripUnitId: true },
            distinct: ['tripUnitId'],
          }),
          tx.allocationEvent.findMany({
            where: { tripUnitId: { in: unitIds } },
            select: { tripUnitId: true },
            distinct: ['tripUnitId'],
          }),
        ]);
        const referenced = new Set(
          [...holdRefs, ...bookingRefs, ...spanRefs, ...eventRefs].map(
            (r) => r.tripUnitId,
          ),
        );

        const plan = planSwap(
          oldUnits.map((u) => ({
            id: u.id,
            label: u.unitLabel,
            unitTypeId: u.unitTypeId,
            occupied: u.heldQty + u.soldQty,
            referenced: referenced.has(u.id),
          })),
          layout.drafts,
        );
        const byId = new Map(oldUnits.map((u) => [u.id, u]));

        for (const k of plan.keep) {
          const old = byId.get(k.oldId)!;
          const status = unitStatusFor(
            Object.entries(statusIds).find(
              ([, sid]) => sid === old.statusId,
            )?.[0] ?? 'AVAILABLE',
            {
              capacity: k.draft.capacity,
              heldQty: old.heldQty,
              soldQty: old.soldQty,
            },
          );
          await tx.tripUnit.update({
            where: { id: k.oldId },
            data: {
              unitLabel: k.draft.label,
              cellTypeId: k.draft.cellTypeId,
              unitTypeId: k.draft.unitTypeId,
              capacity: k.draft.capacity,
              statusId: statusIds[status],
              attributes: {
                ...k.draft.attributes,
                cell_id: Number(k.draft.cellId),
              } as Prisma.InputJsonValue,
              version: { increment: 1 },
            },
          });
        }
        if (plan.remove.length > 0) {
          await tx.tripUnit.deleteMany({ where: { id: { in: plan.remove } } });
        }
        if (plan.block.length > 0) {
          await tx.tripUnit.updateMany({
            where: { id: { in: plan.block } },
            data: { statusId: blockedId, version: { increment: 1 } },
          });
        }
        if (plan.create.length > 0) {
          const template = oldUnits[0];
          if (!template) {
            throw new UnprocessableEntityException(
              'The trip has no seats to copy prices from',
            );
          }
          await this.support.createUnits(tx, {
            tenantId,
            tripId,
            drafts: plan.create,
            statusId: statusIds.AVAILABLE,
            poolId: await this.ops.idOf('ALLOCATION_POOL', 'SHARED', 'pool'),
            price: template.basePrice,
            currencyId: template.currencyId,
          });
        }

        const updated = await tx.trip.update({
          where: { id: tripId },
          data: {
            resourceId: newResourceId,
            layoutSnapshot: layout.snapshot as Prisma.InputJsonValue,
            version: { increment: 1 },
          },
          select: TRIP_SELECT,
        });
        await this.ops.logTripChange(tx, {
          tenantId,
          tripId,
          actorId,
          changeType: 'RESOURCE_SWAP',
          oldValue:
            locked.resourceId === null ? null : `resource ${locked.resourceId}`,
          newValue: `resource ${newResourceId}${dto.reason ? `: ${dto.reason}` : ''}`,
        });
        await this.ops.writeOutbox(tx, {
          tenantId,
          eventCode: 'TRIP_RESOURCE_SWAPPED',
          payload: {
            trip_id: Number(tripId),
            trip_code: current.tripCode,
            old_resource_id:
              locked.resourceId === null ? null : Number(locked.resourceId),
            new_resource_id: Number(newResourceId),
            reason: dto.reason ?? null,
          },
        });
        await this.access.audit(tx, {
          tenantId,
          actorId: actorId.toString(),
          action: 'UPDATE',
          entity: 'TRIP',
          entityId: tripId,
          diff: {
            resource: {
              from:
                locked.resourceId === null ? null : Number(locked.resourceId),
              to: Number(newResourceId),
            },
            kept: plan.keep.length,
            created: plan.create.length,
            removed: plan.remove.length,
            blocked: plan.block.length,
          } as Prisma.InputJsonValue,
        });
        return toTrip(updated);
      },
      { timeout: 60_000 },
    );
  }
}
