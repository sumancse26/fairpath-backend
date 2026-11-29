import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type {
  ApprovalRequestListQueryType,
  CreateApprovalRequestType,
} from '../dto/approval-request.dto.js';

const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
const SUPER_ADMIN_ROLE_ID = 1n;
const TENANT_ADMIN_ROLE_ID = 2n;
const DEFAULT_PAGE_SIZE = 20;

const PERMISSION_REQUEST = 'approval.request';
const PERMISSION_REVIEW = 'approval.review';

type DecisionStatus = 'APPROVED' | 'REJECTED';

interface Scope {
  isSuperAdmin: boolean;
  tenantId: bigint | null;
  roleId: bigint | null;
}

const REQUEST_INCLUDE = {
  actionType: { select: { code: true } },
  status: { select: { code: true } },
} satisfies Prisma.ApprovalRequestInclude;

type ApprovalRequestRow = Prisma.ApprovalRequestGetPayload<{
  include: typeof REQUEST_INCLUDE;
}>;

@Injectable()
export class ApprovalRequestsService {
  constructor(private readonly db: DatabaseService) {}

  async list(
    query: ApprovalRequestListQueryType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const scope = await this.resolveScope(user, cookieTenantId);
    const page = query.page || 1;
    const limit = query.limit || DEFAULT_PAGE_SIZE;

    const where: Prisma.ApprovalRequestWhereInput = {};
    if (scope.tenantId !== null) {
      where.tenantId = scope.tenantId;
    }
    if (query.status) {
      where.status = { code: query.status.trim().toUpperCase() };
    }
    if (query.action_type) {
      where.actionType = { code: query.action_type.trim().toUpperCase() };
    }

    const [total, rows] = await Promise.all([
      this.db.approvalRequest.count({ where }),
      this.db.approvalRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.parseSort(query.sort),
        include: REQUEST_INCLUDE,
      }),
    ]);

    return {
      data: rows.map((row) => this.toResponse(row)),
      meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
    };
  }

  /** Active staff who hold `approval.review` in the scoped tenant. */
  async listCheckers(cookieTenantId?: string, user?: AuthUser) {
    const scope = await this.resolveScope(user, cookieTenantId);

    const memberships = await this.db.membership.findMany({
      where: {
        statusId: ACTIVE_MEMBERSHIP_STATUS_ID,
        ...(scope.tenantId !== null && { tenantId: scope.tenantId }),
        role: {
          rolePermissions: {
            some: { permission: { code: PERMISSION_REVIEW } },
          },
        },
      },
      orderBy: { staffUserId: 'asc' },
      select: {
        tenantId: true,
        staffUser: { select: { id: true, fullName: true, email: true } },
        role: { select: { id: true, name: true } },
      },
    });

    return memberships.map((m) => ({
      id: Number(m.staffUser.id),
      full_name: m.staffUser.fullName,
      email: m.staffUser.email,
      tenant_id: m.tenantId !== null ? Number(m.tenantId) : null,
      role_id: Number(m.role.id),
      role_name: m.role.name,
    }));
  }

  async create(
    payload: CreateApprovalRequestType,
    cookieTenantId?: string,
    cookieRoleId?: string,
    user?: AuthUser,
  ) {
    const scope = await this.resolveScope(user, cookieTenantId, cookieRoleId);
    if (scope.tenantId === null) {
      throw new UnauthorizedException('Tenant ID is required in cookie');
    }
    await this.assertPermission(scope, PERMISSION_REQUEST);

    const tenantId = scope.tenantId;
    const makerId = BigInt(user!.id);

    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId.toString()} not found`);
    }

    const [actionTypeId, pendingStatusId] = await Promise.all([
      this.lookupId('APPROVAL_ACTION_TYPE', payload.action_type),
      this.lookupId('APPROVAL_STATUS', 'PENDING'),
    ]);

    const created = await this.db.$transaction(async (tx) => {
      const row = await tx.approvalRequest.create({
        data: {
          tenantId,
          makerId,
          actionTypeId,
          statusId: pendingStatusId,
          payload: (payload.payload ??
            Prisma.JsonNull) as Prisma.InputJsonValue,
        },
        include: REQUEST_INCLUDE,
      });
      await this.writeAudit(tx, {
        tenantId,
        actorId: makerId,
        action: 'CREATE',
        entityId: row.id,
        diff: { action_type: payload.action_type },
      });
      return row;
    });

    return this.toResponse(created);
  }

  async decide(
    idParam: string,
    decision: DecisionStatus,
    reason: string | undefined,
    cookieTenantId?: string,
    cookieRoleId?: string,
    user?: AuthUser,
  ) {
    const scope = await this.resolveScope(user, cookieTenantId, cookieRoleId);
    await this.assertPermission(scope, PERMISSION_REVIEW);

    const id = this.parseId(idParam);
    const checkerId = BigInt(user!.id);

    const existing = await this.db.approvalRequest.findUnique({
      where: { id },
      include: REQUEST_INCLUDE,
    });
    if (!existing) {
      throw new NotFoundException(`Approval request ${idParam} not found`);
    }
    if (scope.tenantId !== null && existing.tenantId !== scope.tenantId) {
      throw new ForbiddenException(
        'Approval request does not belong to this tenant',
      );
    }
    if (existing.makerId === checkerId && !this.isAdmin(scope)) {
      throw new ForbiddenException(
        'Maker cannot approve or reject their own request',
      );
    }
    if (existing.status.code !== 'PENDING') {
      throw new ConflictException(
        `Approval request is already ${existing.status.code}`,
      );
    }

    const [pendingStatusId, newStatusId] = await Promise.all([
      this.lookupId('APPROVAL_STATUS', 'PENDING'),
      this.lookupId('APPROVAL_STATUS', decision),
    ]);

    const updated = await this.db.$transaction(async (tx) => {
      // Guard against two checkers deciding the same request concurrently.
      const { count } = await tx.approvalRequest.updateMany({
        where: { id, statusId: pendingStatusId },
        data: {
          checkerId,
          statusId: newStatusId,
          reviewedAt: new Date(),
        },
      });
      if (count === 0) {
        throw new ConflictException('Approval request is no longer pending');
      }

      await this.writeAudit(tx, {
        tenantId: existing.tenantId,
        actorId: checkerId,
        action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT',
        entityId: id,
        diff: reason ? { reason } : undefined,
      });

      return tx.approvalRequest.findUniqueOrThrow({
        where: { id },
        include: REQUEST_INCLUDE,
      });
    });

    return this.toResponse(updated);
  }

  /** Tenant/role from the user's active membership; cookies are fallbacks. */
  private async resolveScope(
    user: AuthUser | undefined,
    cookieTenantId?: string,
    cookieRoleId?: string,
  ): Promise<Scope> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    const membership = await this.db.membership.findFirst({
      where: {
        staffUserId: BigInt(user.id),
        statusId: ACTIVE_MEMBERSHIP_STATUS_ID,
      },
      orderBy: { id: 'asc' },
      select: { tenantId: true, roleId: true },
    });

    let tenantId = membership?.tenantId ?? null;
    if (tenantId === null) {
      if (!user.isSuperAdmin) {
        throw new ForbiddenException('User is not assigned to a tenant');
      }
      const fromCookie = cookieTenantId?.trim();
      if (fromCookie) {
        tenantId = this.parseId(fromCookie, 'Invalid tenant ID');
      }
    }

    const roleFromCookie = cookieRoleId?.trim();
    const roleId =
      membership?.roleId ??
      (roleFromCookie && /^\d+$/.test(roleFromCookie)
        ? BigInt(roleFromCookie)
        : null);

    return { isSuperAdmin: user.isSuperAdmin, tenantId, roleId };
  }

  /** Super admins and tenant admins may decide their own requests. */
  private isAdmin(scope: Scope): boolean {
    return (
      scope.isSuperAdmin ||
      scope.roleId === SUPER_ADMIN_ROLE_ID ||
      scope.roleId === TENANT_ADMIN_ROLE_ID
    );
  }

  private async assertPermission(
    scope: Scope,
    permissionCode: string,
  ): Promise<void> {
    if (scope.isSuperAdmin) {
      return;
    }

    const granted =
      scope.roleId !== null &&
      (await this.db.rolePermission.findFirst({
        where: { roleId: scope.roleId, permission: { code: permissionCode } },
        select: { roleId: true },
      }));
    if (!granted) {
      throw new ForbiddenException(
        `Missing permission ${permissionCode} for this action`,
      );
    }
  }

  private async lookupId(group: string, code: string): Promise<bigint> {
    const row = await this.db.lookupDtl.findFirst({
      where: { code, lookupMst: { code: group } },
      select: { id: true },
    });
    if (!row) {
      throw new NotFoundException(`Lookup ${group}.${code} not found`);
    }
    return row.id;
  }

  private async writeAudit(
    tx: Prisma.TransactionClient,
    entry: {
      tenantId: bigint;
      actorId: bigint;
      action: 'CREATE' | 'APPROVE' | 'REJECT';
      entityId: bigint;
      diff?: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    const [actorTypeId, actionId, entityTypeId] = await Promise.all([
      this.lookupId('ACTOR_TYPE', 'STAFF'),
      this.lookupId('AUDIT_ACTION', entry.action),
      this.lookupId('ENTITY_TYPE', 'APPROVAL_REQUEST'),
    ]);
    await tx.auditLog.create({
      data: {
        tenantId: entry.tenantId,
        actorTypeId,
        actorId: entry.actorId,
        actionId,
        entityTypeId,
        entityId: entry.entityId,
        diff: entry.diff ?? Prisma.JsonNull,
      },
    });
  }

  private toResponse(row: ApprovalRequestRow) {
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      maker_id: Number(row.makerId),
      checker_id: row.checkerId !== null ? Number(row.checkerId) : null,
      action_type: row.actionType.code,
      payload: row.payload,
      status: row.status.code,
      reviewed_at: row.reviewedAt?.toISOString() ?? null,
    };
  }

  private parseSort(
    sort?: string,
  ): Prisma.ApprovalRequestOrderByWithRelationInput {
    const [field, dir] = sort?.split(':') ?? [];
    const direction = dir?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    switch (field?.toLowerCase()) {
      case 'reviewed_at':
      case 'reviewedat':
        return { reviewedAt: direction };
      case 'id':
      default:
        return { id: direction };
    }
  }

  private parseId(value: string, message = 'Invalid ID'): bigint {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new BadRequestException(message);
    }
    return BigInt(trimmed);
  }
}
