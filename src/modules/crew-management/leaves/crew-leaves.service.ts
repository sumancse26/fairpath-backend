import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { hasPermission } from '../../tenancy-access/feature-access/effective-access.js';
import {
  CREW_MANAGE,
  CREW_READ,
  CrewAccessService,
  dateOut,
  toDate,
} from '../common/crew-access.service.js';
import { crewJobs } from '../common/crew-jobs.js';
import { leaveDays, leaveWindow, overlaps } from '../common/crew-rules.js';
import type { CreateLeaveDto, LeaveListQuery } from '../dto/crew.dto.js';

/** Longest single leave, in days. */
export const MAX_LEAVE_DAYS = 366;

/** Held by admins and HR; `crew.manage` alone cannot grant leave. */
export const CREW_LEAVE_APPROVE = 'crew.leave.approve';

const SELECT = {
  id: true,
  tenantId: true,
  crewMemberId: true,
  leaveTypeId: true,
  startDate: true,
  endDate: true,
  statusId: true,
} satisfies Prisma.CrewLeaveSelect;

type Row = Prisma.CrewLeaveGetPayload<{ select: typeof SELECT }>;

export function toLeave(row: Row) {
  return {
    id: Number(row.id),
    tenant_id: Number(row.tenantId),
    crew_member_id: Number(row.crewMemberId),
    leave_type_id: Number(row.leaveTypeId),
    start_date: dateOut(row.startDate),
    end_date: dateOut(row.endDate),
    status_id: Number(row.statusId),
  };
}

@Injectable()
export class CrewLeavesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly lookups: LookupResolver,
    private readonly crew: CrewAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    crewId: number,
    query: LeaveListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CREW_READ,
      tenantHeader,
      false,
    );
    const member = await this.db.crewMember.findFirst({
      where: {
        id: BigInt(crewId),
        ...(tenantId !== undefined && { tenantId }),
      },
      select: { id: true },
    });
    if (!member) {
      await this.crew.crewOrThrow(tenantId ?? 0n, crewId); // throws the 404
    }
    const { page, limit } = query;
    const where: Prisma.CrewLeaveWhereInput = {
      crewMemberId: BigInt(crewId),
      ...(query.leave_type_id !== undefined && {
        leaveTypeId: BigInt(query.leave_type_id),
      }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
      ...(query.from && { endDate: { gte: toDate(query.from) } }),
      ...(query.to && { startDate: { lte: toDate(query.to) } }),
    };
    const [rows, total] = await Promise.all([
      this.db.crewLeave.findMany({
        where,
        select: SELECT,
        orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.crewLeave.count({ where }),
    ]);
    const result = paginated(rows.map(toLeave), total, page, limit);
    // Drives the Approve / Reject buttons.
    const canApprove =
      user!.isSuperAdmin ||
      (await hasPermission(
        this.db,
        { userId: user!.id, roleId: user!.roleId, tenantId: tenantId! },
        CREW_LEAVE_APPROVE,
      ));
    return { ...result, meta: { ...result.meta, can_approve: canApprove } };
  }

  /**
   * Submits a leave (pending by default) or records an approved one. A leave
   * cannot overlap another pending or approved leave of the person, and an
   * approved one cannot cover a trip they are already rostered on: replace
   * them on the trip first.
   */
  async create(
    user: AuthUser | undefined,
    crewId: number,
    dto: CreateLeaveDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CREW_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);
    const member = await this.crew.crewOrThrow(tenantId, crewId);
    this.crew.assertNotTerminated(member.status);

    const leaveTypeId = await this.lookups.assertId(
      'LEAVE_TYPE',
      BigInt(dto.leave_type_id),
      'leave_type_id',
    );
    const statusId = dto.status_id
      ? await this.lookups.assertId(
          'LEAVE_STATUS',
          BigInt(dto.status_id),
          'status_id',
        )
      : await this.crew.requireId('LEAVE_STATUS', 'PENDING');
    const statusCode = (await this.lookups.codesOf([statusId])).get(statusId);
    if (statusCode !== 'PENDING' && statusCode !== 'APPROVED') {
      throw new UnprocessableEntityException(
        'A new leave must be pending or approved',
      );
    }
    // Recording a leave as approved is approving it.
    if (statusCode === 'APPROVED') {
      await this.tenantAccess.resolve(
        user,
        CREW_LEAVE_APPROVE,
        tenantHeader,
        true,
      );
    }

    const start = toDate(dto.start_date);
    const end = toDate(dto.end_date);
    if (leaveDays(start, end) > MAX_LEAVE_DAYS) {
      throw new UnprocessableEntityException(
        `A leave can last at most ${MAX_LEAVE_DAYS} days`,
      );
    }
    const window = leaveWindow(start, end);

    const row = await this.db.$transaction(async (tx) => {
      // Same lock the roster takes, so a leave and an assignment cannot both slip in.
      await this.crew.lock(tx, `crew:${tenantId}:${member.id}`);

      const open = await tx.crewLeave.findFirst({
        where: {
          crewMemberId: member.id,
          status: { code: { in: ['PENDING', 'APPROVED'] } },
          startDate: { lte: end },
          endDate: { gte: start },
        },
        select: { id: true },
      });
      if (open) {
        throw new ConflictException(
          `Overlaps leave ${open.id} of this crew member`,
        );
      }

      if (statusCode === 'APPROVED') {
        await this.assertNotRostered(tx, tenantId, member.id, window);
      }

      const created = await tx.crewLeave.create({
        data: {
          tenantId,
          crewMemberId: member.id,
          leaveTypeId,
          startDate: start,
          endDate: end,
          statusId,
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: statusCode === 'APPROVED' ? 'APPROVE' : 'CREATE',
        entity: 'CREW_LEAVE',
        entityId: created.id,
        diff: { after: toLeave(created) } as Prisma.InputJsonValue,
      });
      return created;
    });
    return toLeave(row);
  }

  /**
   * Approves or rejects a pending leave. Only holders of
   * `crew.leave.approve` may; an approval cannot cover a trip the person is
   * rostered on.
   */
  async decide(
    user: AuthUser | undefined,
    crewId: number,
    leaveId: number,
    decision: 'APPROVED' | 'REJECTED',
    tenantHeader?: string,
  ) {
    const scope = await this.tenantAccess.resolve(
      user,
      CREW_LEAVE_APPROVE,
      tenantHeader,
      false,
    );
    const actor = this.access.requireUser(user);
    const found = await this.db.crewLeave.findFirst({
      where: {
        id: BigInt(leaveId),
        crewMemberId: BigInt(crewId),
        ...(scope !== undefined && { tenantId: scope }),
      },
      select: SELECT,
    });
    if (!found) {
      throw new NotFoundException(`Leave ${leaveId} not found`);
    }
    const { tenantId, crewMemberId } = found;
    if (decision === 'APPROVED') {
      const member = await this.crew.crewOrThrow(tenantId, crewId);
      this.crew.assertNotTerminated(member.status);
    }
    const [pendingId, statusId] = await Promise.all([
      this.crew.requireId('LEAVE_STATUS', 'PENDING'),
      this.crew.requireId('LEAVE_STATUS', decision),
    ]);

    const row = await this.db.$transaction(async (tx) => {
      await this.crew.lock(tx, `crew:${tenantId}:${crewMemberId}`);
      if (decision === 'APPROVED' && found.startDate && found.endDate) {
        await this.assertNotRostered(
          tx,
          tenantId,
          crewMemberId,
          leaveWindow(found.startDate, found.endDate),
        );
      }
      // Conditional on PENDING, so two decisions cannot both win.
      const { count } = await tx.crewLeave.updateMany({
        where: { id: found.id, statusId: pendingId },
        data: { statusId },
      });
      if (count === 0) {
        throw new ConflictException('Only a pending leave can be decided');
      }
      const updated = { ...found, statusId };
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT',
        entity: 'CREW_LEAVE',
        entityId: found.id,
        diff: {
          before: toLeave(found),
          after: toLeave(updated),
        } as Prisma.InputJsonValue,
      });
      return updated;
    });
    return toLeave(row);
  }

  private async assertNotRostered(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    crewMemberId: bigint,
    window: ReturnType<typeof leaveWindow>,
  ): Promise<void> {
    const jobs = (await crewJobs(tx, tenantId, crewMemberId, window, 1)).filter(
      (j) => j.dutyCode !== 'COMPLETED' && overlaps(j.window, window),
    );
    if (jobs.length > 0) {
      throw new ConflictException(
        `Already rostered on ${jobs.map((j) => j.tripCode).join(', ')} during these dates; replace them there first`,
      );
    }
  }
}
