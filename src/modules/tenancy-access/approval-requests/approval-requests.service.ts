import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Prisma,
  type ApprovalRequest,
} from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { hasPermission } from '../feature-access/effective-access.js';
import { TtlCache } from '../../../common/utils/ttl-cache.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { moveUnitsInTx } from '../../operations-allocation/allocation/move-units.js';
import type {
  ApprovalRequestListQueryType,
  CreateApprovalRequestType,
} from '../dto/approval-request.dto.js';

const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
const SUPER_ADMIN_ROLE_ID = 1n;
const TENANT_ADMIN_ROLE_ID = 2n;
const DEFAULT_PAGE_SIZE = 20;

/** Lookup rows are seed data: ids never change while the app runs. */
const LOOKUP_CACHE_TTL_MS = 10 * 60 * 1000;
/** Role permission changes reach running instances within this window. */
const PERMISSION_CACHE_TTL_MS = 30 * 1000;

const PERMISSION_REQUEST = 'approval.request';
const PERMISSION_REVIEW = 'approval.review';

type DecisionStatus = 'APPROVED' | 'REJECTED';

interface Scope {
  userId: string;
  isSuperAdmin: boolean;
  tenantId: bigint | null;
  roleId: bigint | null;
}

/**
 * Rows are read without joining lookup tables: status and action-type ids are
 * turned into codes from an in-memory cache, which keeps list queries simple.
 * Maker and checker names are joined so clients can show who asked and who decided.
 */
const PEOPLE = {
  maker: { select: { fullName: true } },
  checker: { select: { fullName: true } },
} satisfies Prisma.ApprovalRequestInclude;

type ApprovalRequestRow = ApprovalRequest & {
  maker?: { fullName: string } | null;
  checker?: { fullName: string } | null;
};

/** Who is looking, to tell them per row whether they may approve or reject. */
interface Viewer {
  userId: bigint;
  /** Has approval.review (or is a super admin). */
  canReview: boolean;
  /** May decide their own requests (super / tenant admin). */
  isAdmin: boolean;
}

@Injectable()
export class ApprovalRequestsService {
  private readonly lookupCache = new TtlCache<string, bigint>(
    LOOKUP_CACHE_TTL_MS,
  );
  private readonly lookupCodeCache = new TtlCache<bigint, string>(
    LOOKUP_CACHE_TTL_MS,
  );
  private readonly permissionCache = new TtlCache<string, boolean>(
    PERMISSION_CACHE_TTL_MS,
  );

  constructor(private readonly db: DatabaseService) {}

  async list(
    query: ApprovalRequestListQueryType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const scope = await this.resolveScope(user, cookieTenantId);
    const page = query.page || 1;
    const limit = query.limit || DEFAULT_PAGE_SIZE;

    // Whether this user can raise a request (same checks as `create`), so clients can
    // hide "New request" instead of letting the user fill in a form that is refused.
    const canRequest =
      scope.tenantId !== null &&
      (await this.hasPermission(scope, PERMISSION_REQUEST));

    const emptyPage = {
      data: [],
      meta: { total: 0, page, limit, pages: 1, can_request: canRequest },
    };

    const where: Prisma.ApprovalRequestWhereInput = {};
    if (scope.tenantId !== null) {
      where.tenantId = scope.tenantId;
    }
    // Reviewers see every request; those who only raise them see their own.
    if (!(await this.hasPermission(scope, PERMISSION_REVIEW))) {
      await this.assertPermission(scope, PERMISSION_REQUEST);
      where.makerId = BigInt(scope.userId);
    }
    if (query.status) {
      const statusId = await this.findLookupId(
        'APPROVAL_STATUS',
        query.status.trim().toUpperCase(),
      );
      if (statusId === null) {
        return emptyPage; // Unknown status: nothing can match.
      }
      where.statusId = statusId;
    }
    if (query.action_type) {
      const actionTypeId = await this.findLookupId(
        'APPROVAL_ACTION_TYPE',
        query.action_type.trim().toUpperCase(),
      );
      if (actionTypeId === null) {
        return emptyPage;
      }
      where.actionTypeId = actionTypeId;
    }

    const [total, rows, canReview] = await Promise.all([
      this.db.approvalRequest.count({ where }),
      this.db.approvalRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.parseSort(query.sort),
        include: PEOPLE,
      }),
      this.hasPermission(scope, PERMISSION_REVIEW),
    ]);
    const viewer: Viewer | undefined = user
      ? { userId: BigInt(user.id), canReview, isAdmin: this.isAdmin(scope) }
      : undefined;

    return {
      data: await Promise.all(rows.map((row) => this.toResponse(row, viewer))),
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        can_request: canRequest,
      },
    };
  }

  /** Active staff who hold `approval.review` in the scoped tenant. */
  async listCheckers(cookieTenantId?: string, user?: AuthUser) {
    const scope = await this.resolveScope(user, cookieTenantId);
    if (!(await this.hasPermission(scope, PERMISSION_REVIEW))) {
      await this.assertPermission(scope, PERMISSION_REQUEST);
    }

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
        include: PEOPLE,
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

    const [pendingStatusId, newStatusId] = await Promise.all([
      this.lookupId('APPROVAL_STATUS', 'PENDING'),
      this.lookupId('APPROVAL_STATUS', decision),
    ]);
    if (existing.statusId !== pendingStatusId) {
      const current = await this.lookupCode(existing.statusId);
      throw new ConflictException(`Approval request is already ${current}`);
    }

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

      if (decision === 'APPROVED') {
        await this.applyApproved(tx, existing);
      } else {
        await this.applyRejected(tx, existing);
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
        include: PEOPLE,
      });
    });

    return this.toResponse(updated);
  }

  /**
   * Carries out what an approved request asked for, inside the decision's
   * transaction so the two cannot diverge. LAYOUT_PUBLISH turns the DRAFT
   * layout template PUBLISHED; ALLOCATION_CHANGE_NEAR_DEPARTURE moves the
   * requested seats into their new pool.
   */
  private async applyApproved(
    tx: Prisma.TransactionClient,
    request: ApprovalRequest,
  ): Promise<void> {
    const action = await this.lookupCode(request.actionTypeId);
    if (action === 'ALLOCATION_CHANGE_NEAR_DEPARTURE') {
      return this.applyUnitMove(tx, request);
    }
    if (action !== 'LAYOUT_PUBLISH') {
      return;
    }
    const layoutId = (request.payload as { layout_id?: unknown } | null)
      ?.layout_id;
    if (typeof layoutId !== 'number' || !Number.isSafeInteger(layoutId)) {
      throw new ConflictException(
        'Approval request has no layout_id to publish',
      );
    }
    const [draftId, publishedId] = await Promise.all([
      this.lookupId('LAYOUT_STATUS', 'DRAFT'),
      this.lookupId('LAYOUT_STATUS', 'PUBLISHED'),
    ]);
    const { count } = await tx.layoutTemplate.updateMany({
      where: {
        id: BigInt(layoutId),
        tenantId: request.tenantId,
        statusId: draftId,
      },
      data: { statusId: publishedId },
    });
    if (count === 0) {
      throw new ConflictException(
        'Layout template is no longer a DRAFT of this tenant',
      );
    }
  }

  /**
   * A rejected LAYOUT_PUBLISH turns the DRAFT layout template REJECTED. It
   * never fails the decision: a request whose layout is missing or no longer a
   * DRAFT must still be rejectable. Other actions have nothing to mark.
   */
  private async applyRejected(
    tx: Prisma.TransactionClient,
    request: ApprovalRequest,
  ): Promise<void> {
    if ((await this.lookupCode(request.actionTypeId)) !== 'LAYOUT_PUBLISH') {
      return;
    }
    const layoutId = (request.payload as { layout_id?: unknown } | null)
      ?.layout_id;
    if (typeof layoutId !== 'number' || !Number.isSafeInteger(layoutId)) {
      return;
    }
    const [draftId, rejectedId] = await Promise.all([
      this.lookupId('LAYOUT_STATUS', 'DRAFT'),
      this.lookupId('LAYOUT_STATUS', 'REJECTED'),
    ]);
    await tx.layoutTemplate.updateMany({
      where: {
        id: BigInt(layoutId),
        tenantId: request.tenantId,
        statusId: draftId,
      },
      data: { statusId: rejectedId },
    });
  }

  /** Performs the seat move a checker approved (`POST /allocation/move-units` near departure). */
  private async applyUnitMove(
    tx: Prisma.TransactionClient,
    request: ApprovalRequest,
  ): Promise<void> {
    const p = request.payload as {
      trip_id?: unknown;
      trip_unit_ids?: unknown;
      to_pool_id?: unknown;
      reason?: unknown;
    } | null;
    const unitIds = Array.isArray(p?.trip_unit_ids) ? p.trip_unit_ids : [];
    if (
      !Number.isSafeInteger(p?.trip_id) ||
      !Number.isSafeInteger(p?.to_pool_id) ||
      unitIds.length === 0 ||
      !unitIds.every((id) => Number.isSafeInteger(id))
    ) {
      throw new ConflictException('Approval request has no seats to move');
    }
    await moveUnitsInTx(tx, {
      tenantId: request.tenantId,
      tripId: BigInt(p!.trip_id as number),
      unitIds: (unitIds as number[]).map(BigInt),
      toPoolId: BigInt(p!.to_pool_id as number),
      actorId: request.makerId,
      reason: typeof p!.reason === 'string' ? p!.reason : null,
    });
  }

  /**
   * Tenant/role from the user's primary active membership, which the auth
   * guard already loaded for this request; cookies are fallbacks.
   */
  private async resolveScope(
    user: AuthUser | undefined,
    cookieTenantId?: string,
    cookieRoleId?: string,
  ): Promise<Scope> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    // A user without an active membership has no role.
    const hasMembership = user.roleId !== null;
    let tenantId =
      hasMembership && user.tenantId ? BigInt(user.tenantId) : null;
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
      (hasMembership ? BigInt(user.roleId!) : null) ??
      (roleFromCookie && /^\d+$/.test(roleFromCookie)
        ? BigInt(roleFromCookie)
        : null);

    return {
      userId: user.id,
      isSuperAdmin: user.isSuperAdmin,
      tenantId,
      roleId,
    };
  }

  /** Super admins and tenant admins may decide their own requests. */
  private isAdmin(scope: Scope): boolean {
    return (
      scope.isSuperAdmin ||
      scope.roleId === SUPER_ADMIN_ROLE_ID ||
      scope.roleId === TENANT_ADMIN_ROLE_ID
    );
  }

  /** Super admins have every permission; others through grants (cached briefly). */
  private async hasPermission(
    scope: Scope,
    permissionCode: string,
  ): Promise<boolean> {
    if (scope.isSuperAdmin) {
      return true;
    }
    return this.permissionCache.getOrLoad(
      `${scope.userId}:${scope.roleId}:${permissionCode}`,
      () => hasPermission(this.db, scope, permissionCode),
    );
  }

  private async assertPermission(
    scope: Scope,
    permissionCode: string,
  ): Promise<void> {
    if (!(await this.hasPermission(scope, permissionCode))) {
      throw new ForbiddenException(
        `Missing permission ${permissionCode} for this action`,
      );
    }
  }

  private lookupId(group: string, code: string): Promise<bigint> {
    return this.lookupCache.getOrLoad(`${group}.${code}`, async () => {
      const row = await this.db.lookupDtl.findFirst({
        where: { code, lookupMst: { code: group } },
        select: { id: true },
      });
      if (!row) {
        // Rejections are never cached, so a later seed is picked up.
        throw new NotFoundException(`Lookup ${group}.${code} not found`);
      }
      return row.id;
    });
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

  /**
   * API shape of a request. With a `viewer` (list), `can_decide` says whether they may
   * approve or reject it now: pending, has approval.review, and not their own unless admin.
   */
  private async toResponse(row: ApprovalRequestRow, viewer?: Viewer) {
    const [actionType, status] = await Promise.all([
      this.lookupCode(row.actionTypeId),
      this.lookupCode(row.statusId),
    ]);
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      maker_id: Number(row.makerId),
      maker_name: row.maker?.fullName ?? null,
      checker_id: row.checkerId !== null ? Number(row.checkerId) : null,
      checker_name: row.checker?.fullName ?? null,
      action_type: actionType,
      payload: row.payload,
      status,
      reviewed_at: row.reviewedAt?.toISOString() ?? null,
      ...(viewer && {
        can_decide:
          status === 'PENDING' &&
          viewer.canReview &&
          (row.makerId !== viewer.userId || viewer.isAdmin),
      }),
    };
  }

  /** Code of a lookup row by id, from cache. */
  private lookupCode(id: bigint): Promise<string> {
    return this.lookupCodeCache.getOrLoad(id, async () => {
      const row = await this.db.lookupDtl.findUnique({
        where: { id },
        select: { code: true },
      });
      if (!row) {
        throw new NotFoundException(`Lookup ${id.toString()} not found`);
      }
      return row.code;
    });
  }

  /** Like `lookupId`, but `null` for an unknown code (used by filters). */
  private async findLookupId(
    group: string,
    code: string,
  ): Promise<bigint | null> {
    try {
      return await this.lookupId(group, code);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return null;
      }
      throw error;
    }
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
