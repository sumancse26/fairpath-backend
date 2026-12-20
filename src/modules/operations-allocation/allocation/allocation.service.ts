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
import { CatalogAccessService } from '../../catalog/common/catalog-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { OperationsAccessService } from '../common/operations-access.service.js';
import { SYSTEM_POOLS } from '../common/inventory.js';
import { PRE_DEPARTURE_STATUSES } from '../trips/trip-status.js';
import type {
  AllocationEventListQuery,
  AllocationRuleListQuery,
  MoveUnitsDto,
  SaveAllocationRuleDto,
} from '../dto/operations.dto.js';
import {
  EVENT_SELECT,
  moveUnitsInTx,
  toAllocationEvent,
} from './move-units.js';

const DEFAULT_CUTOFF_MINUTES = 120;
const ALLOCATE = 'allocation.manage';

const RULE_SELECT = {
  id: true,
  tenantId: true,
  branchId: true,
  agentId: true,
  scopeTypeId: true,
  scopeId: true,
  poolId: true,
  allocationModeId: true,
  quotaUnitIds: true,
  quotaCount: true,
  releaseAt: true,
  releaseToPoolId: true,
} satisfies Prisma.AllocationRuleSelect;

type RuleRow = Prisma.AllocationRuleGetPayload<{ select: typeof RULE_SELECT }>;

const RULE_SORT = {
  id: 'id',
  quota_count: 'quotaCount',
  release_at: 'releaseAt',
};

@Injectable()
export class AllocationService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  /**
   * Moves AVAILABLE seats between pools. With MAKER_CHECKER on the tenant's
   * plan and the trip departing within the cutoff, it only raises an
   * `ALLOCATION_CHANGE_NEAR_DEPARTURE` approval request; the seats move when a
   * checker approves it.
   */
  async moveUnits(
    user: AuthUser | undefined,
    dto: MoveUnitsDto,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      ALLOCATE,
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const actorId = BigInt(this.access.requireUser(user).id);
    const tripId = BigInt(dto.trip_id);

    const pool = await this.ops.assertLookup(
      dto.to_pool_id,
      'ALLOCATION_POOL',
      'to_pool_id',
    );
    if (SYSTEM_POOLS.includes(pool.code)) {
      throw new UnprocessableEntityException(
        `Seats cannot be moved into the ${pool.code} pool by hand`,
      );
    }

    const trip = await this.db.trip.findFirst({
      where: { id: tripId, tenantId },
      select: {
        id: true,
        status: { select: { code: true } },
        tripStops: {
          select: { scheduledDep: true },
          orderBy: { seq: 'asc' },
          take: 1,
        },
      },
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${dto.trip_id} not found`);
    }
    if (!PRE_DEPARTURE_STATUSES.has(trip.status.code)) {
      throw new ConflictException(
        `Trip is ${trip.status.code}; seats can only move before departure`,
      );
    }

    const departure = trip.tripStops[0]?.scheduledDep ?? null;
    if (departure && (await this.catalog.makerCheckerEnabled(tenantId))) {
      const cutoff = await this.ops.numberSetting(
        tenantId,
        'ALLOCATION_CUTOFF_MINUTES',
        DEFAULT_CUTOFF_MINUTES,
      );
      if (departure.getTime() - Date.now() < cutoff * 60_000) {
        return this.requestApproval(tenantId, actorId, dto);
      }
    }

    const events = await this.db.$transaction(
      async (tx) => {
        const moved = await moveUnitsInTx(tx, {
          tenantId,
          tripId,
          unitIds: dto.trip_unit_ids.map(BigInt),
          toPoolId: pool.id,
          actorId,
          reason: dto.reason ?? null,
        });
        await this.access.audit(tx, {
          tenantId,
          actorId: actorId.toString(),
          action: 'ALLOCATE',
          entity: 'TRIP',
          entityId: tripId,
          diff: {
            to_pool_id: dto.to_pool_id,
            trip_unit_ids: moved.map((e) => Number(e.tripUnitId)),
          } as Prisma.InputJsonValue,
        });
        return moved;
      },
      { timeout: 30_000 },
    );
    return paginated(
      events.map(toAllocationEvent),
      events.length,
      1,
      Math.max(events.length, 1),
    );
  }

  // ------------------------------------------------------------- rules

  async listRules(
    user: AuthUser | undefined,
    query: AllocationRuleListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      ALLOCATE,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, RULE_SORT, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.AllocationRuleWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(query.pool_id !== undefined && { poolId: BigInt(query.pool_id) }),
      ...(query.scope_type_id !== undefined && {
        scopeTypeId: BigInt(query.scope_type_id),
      }),
      ...(query.branch_id !== undefined && {
        branchId: BigInt(query.branch_id),
      }),
      ...(query.agent_id !== undefined && { agentId: BigInt(query.agent_id) }),
    };
    const [rows, total] = await Promise.all([
      this.db.allocationRule.findMany({
        where,
        select: RULE_SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.allocationRule.count({ where }),
    ]);
    return paginated(rows.map(toRule), total, page, limit);
  }

  /** Creates an allocation rule, or with `id` replaces that rule's fields. */
  async saveRule(
    user: AuthUser | undefined,
    dto: SaveAllocationRuleDto,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      ALLOCATE,
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const actorId = this.access.requireUser(user).id;

    const [scope, pool, mode] = await Promise.all([
      this.ops.assertLookup(dto.scope_type_id, 'SCOPE_TYPE', 'scope_type_id'),
      this.ops.assertLookup(dto.pool_id, 'ALLOCATION_POOL', 'pool_id'),
      this.ops.assertLookup(
        dto.allocation_mode_id,
        'ALLOCATION_MODE',
        'allocation_mode_id',
      ),
    ]);
    if (SYSTEM_POOLS.includes(pool.code)) {
      throw new UnprocessableEntityException(
        `A rule cannot allocate into the ${pool.code} pool`,
      );
    }
    await this.assertScope(scope.code, BigInt(dto.scope_id), tenantId);
    const unitTypes = await this.ops.assertLookups(
      dto.quota_unit_ids,
      'UNIT_TYPE',
      'quota_unit_ids',
    );

    const timed = mode.code === 'RELEASE_ON_TIME';
    if (timed && (!dto.release_at || !dto.release_to_pool_id)) {
      throw new UnprocessableEntityException(
        'release_at and release_to_pool_id are required to release on time',
      );
    }
    if (!timed && (dto.release_at || dto.release_to_pool_id)) {
      throw new UnprocessableEntityException(
        'release_at and release_to_pool_id only apply to a release-on-time rule',
      );
    }
    if (dto.release_to_pool_id) {
      const target = await this.ops.assertLookup(
        dto.release_to_pool_id,
        'ALLOCATION_POOL',
        'release_to_pool_id',
      );
      if (target.id === pool.id) {
        throw new UnprocessableEntityException(
          'release_to_pool_id must differ from pool_id',
        );
      }
      if (SYSTEM_POOLS.includes(target.code)) {
        throw new UnprocessableEntityException(
          `A rule cannot release into the ${target.code} pool`,
        );
      }
    }
    if (dto.branch_id) {
      const branch = await this.db.branch.findFirst({
        where: { id: BigInt(dto.branch_id), tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new BadRequestException(`Invalid branch_id: ${dto.branch_id}`);
      }
    }
    if (dto.agent_id) {
      const agent = await this.db.agent.findFirst({
        where: { id: BigInt(dto.agent_id), tenantId },
        select: { id: true },
      });
      if (!agent) {
        throw new BadRequestException(`Invalid agent_id: ${dto.agent_id}`);
      }
    }

    const data = {
      branchId: dto.branch_id ? BigInt(dto.branch_id) : null,
      agentId: dto.agent_id ? BigInt(dto.agent_id) : null,
      scopeTypeId: scope.id,
      scopeId: BigInt(dto.scope_id),
      poolId: pool.id,
      allocationModeId: mode.id,
      quotaUnitIds: unitTypes.map((u) => u.id),
      quotaCount: dto.quota_count,
      releaseAt: dto.release_at ? new Date(dto.release_at) : null,
      releaseToPoolId: dto.release_to_pool_id
        ? BigInt(dto.release_to_pool_id)
        : null,
    };
    const existingId = dto.id != null ? BigInt(dto.id) : null;

    const row = await this.db.$transaction(async (tx) => {
      if (existingId !== null) {
        const current = await tx.allocationRule.findFirst({
          where: { id: existingId, tenantId },
          select: { id: true },
        });
        if (!current) {
          throw new NotFoundException(`Allocation rule ${dto.id} not found`);
        }
      }
      const saved =
        existingId === null
          ? await tx.allocationRule.create({
              data: { tenantId, ...data },
              select: RULE_SELECT,
            })
          : await tx.allocationRule.update({
              where: { id: existingId },
              data,
              select: RULE_SELECT,
            });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: existingId === null ? 'CREATE' : 'UPDATE',
        entity: 'ALLOCATION_RULE',
        entityId: saved.id,
        diff: { after: toRule(saved) } as Prisma.InputJsonValue,
      });
      return saved;
    });
    return toRule(row);
  }

  async listEvents(
    user: AuthUser | undefined,
    query: AllocationEventListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      ALLOCATE,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const where: Prisma.AllocationEventWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(query.trip_id !== undefined && { tripId: BigInt(query.trip_id) }),
      ...(query.trip_unit_id !== undefined && {
        tripUnitId: BigInt(query.trip_unit_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.allocationEvent.findMany({
        where,
        select: EVENT_SELECT,
        orderBy: { id: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.allocationEvent.count({ where }),
    ]);
    return paginated(rows.map(toAllocationEvent), total, page, limit);
  }

  // ------------------------------------------------------------- helpers

  /** Raises the checker's approval request for a move close to departure. */
  private async requestApproval(
    tenantId: bigint,
    actorId: bigint,
    dto: MoveUnitsDto,
  ) {
    const [actionTypeId, pendingId] = await Promise.all([
      this.ops.idOf(
        'APPROVAL_ACTION_TYPE',
        'ALLOCATION_CHANGE_NEAR_DEPARTURE',
        'action_type',
      ),
      this.ops.idOf('APPROVAL_STATUS', 'PENDING'),
    ]);
    const payload = {
      action: 'MOVE_UNITS',
      trip_id: dto.trip_id,
      trip_unit_ids: [...new Set(dto.trip_unit_ids)],
      to_pool_id: dto.to_pool_id,
      reason: dto.reason ?? null,
    };
    const request = await this.db.$transaction(async (tx) => {
      const created = await tx.approvalRequest.create({
        data: {
          tenantId,
          makerId: actorId,
          actionTypeId,
          statusId: pendingId,
          payload,
        },
        select: { id: true },
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actorId.toString(),
        action: 'CREATE',
        entity: 'APPROVAL_REQUEST',
        entityId: created.id,
        diff: {
          action_type: 'ALLOCATION_CHANGE_NEAR_DEPARTURE',
          ...payload,
        } as Prisma.InputJsonValue,
      });
      return created;
    });
    return {
      approval_request_id: Number(request.id),
      approval_status: 'PENDING',
    };
  }

  /** The scope id must point at something this tenant owns (or the tenant itself). */
  private async assertScope(
    code: string,
    scopeId: bigint,
    tenantId: bigint,
  ): Promise<void> {
    let ok: boolean;
    switch (code) {
      case 'TENANT':
        ok = scopeId === tenantId;
        break;
      case 'BRANCH':
        ok = !!(await this.db.branch.findFirst({
          where: { id: scopeId, tenantId },
          select: { id: true },
        }));
        break;
      case 'AGENT':
        ok = !!(await this.db.agent.findFirst({
          where: { id: scopeId, tenantId },
          select: { id: true },
        }));
        break;
      case 'PRODUCT_TYPE':
        ok = !!(await this.db.tenantProductType.findFirst({
          where: { tenantId, productTypeId: scopeId, isActive: true },
          select: { productTypeId: true },
        }));
        break;
      case 'SERVICE_LINE':
        ok = !!(await this.db.serviceLine.findFirst({
          where: { id: scopeId, tenantId },
          select: { id: true },
        }));
        break;
      case 'OFFERING':
        ok = !!(await this.db.offering.findFirst({
          where: { id: scopeId, OR: [{ tenantId }, { tenantId: null }] },
          select: { id: true },
        }));
        break;
      case 'RESOURCE':
        ok = !!(await this.db.resource.findFirst({
          where: { id: scopeId, tenantId },
          select: { id: true },
        }));
        break;
      case 'TRIP':
        ok = !!(await this.db.trip.findFirst({
          where: { id: scopeId, tenantId },
          select: { id: true },
        }));
        break;
      default:
        throw new UnprocessableEntityException(
          `An allocation rule cannot be scoped to ${code}`,
        );
    }
    if (!ok) {
      throw new BadRequestException(`Invalid scope_id: ${scopeId}`);
    }
  }
}

function toRule(r: RuleRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    branch_id: r.branchId === null ? null : Number(r.branchId),
    agent_id: r.agentId === null ? null : Number(r.agentId),
    scope_type_id: Number(r.scopeTypeId),
    scope_id: Number(r.scopeId),
    pool_id: Number(r.poolId),
    allocation_mode_id: Number(r.allocationModeId),
    quota_unit_ids: r.quotaUnitIds.map(Number),
    quota_count: r.quotaCount,
    release_at: r.releaseAt ? r.releaseAt.toISOString() : null,
    release_to_pool_id:
      r.releaseToPoolId === null ? null : Number(r.releaseToPoolId),
  };
}
