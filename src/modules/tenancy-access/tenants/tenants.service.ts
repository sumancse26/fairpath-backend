import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AgentListQueryType,
  BranchListQueryType,
  CreateAgentType,
  CreateBranchType,
  CreateTenantType,
  TenantListQueryType,
  UpdateTenantType,
} from '../dto/tenant.dto.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { DatabaseService } from '../../../database/database.service.js';

const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
const TENANT_STATUS_LOOKUP_ID = 1;
const PAYMENT_MODEL_LOOKUP_ID = 2;

const ROLE_SUPER_ADMIN_ID = 1n;
const ROLE_TENANT_ADMIN_ID = 2n;
const ROLE_OPERATIONS_MANAGER_ID = 3n;

const BRANCH_CODE_SLUG_LENGTH = 12;
const BRANCH_CODE_MAX_ATTEMPTS = 5;

const DEFAULT_TENANT_PAGE_SIZE = 10;
const DEFAULT_PAGE_SIZE = 20;

type SortDirection = 'asc' | 'desc';
type SortFieldMap = Record<string, string>;

@Injectable()
export class TenantsService {
  constructor(private readonly db: DatabaseService) {}

  // ---------------------------------------------------------------------------
  // Tenants
  // ---------------------------------------------------------------------------

  async createTenant(payload: CreateTenantType, roleId?: string) {
    await this.assertPlatformSuperAdmin(
      roleId,
      undefined,
      'Only platform Super Admins can create tenants',
    );

    const plan = await this.findPlanOrFail(payload.plan_id);

    const name = payload.name.trim();
    const domain = payload.domain?.trim() || null;

    const existing = await this.db.tenant.findFirst({
      where: {
        OR: [
          { name: { equals: name, mode: 'insensitive' } },
          ...(domain
            ? [{ domain: { equals: domain, mode: 'insensitive' as const } }]
            : []),
        ],
      },
    });
    if (existing) {
      const field =
        existing.name.toLowerCase() === name.toLowerCase() ? 'name' : 'domain';
      throw new ConflictException(`Tenant with this ${field} already exists`);
    }

    const [statusId, paymentModelId] = await Promise.all([
      this.findLookupId(TENANT_STATUS_LOOKUP_ID, 'TENANT_STATUS', 'APPLIED'),
      this.findLookupId(
        PAYMENT_MODEL_LOOKUP_ID,
        'PAYMENT_MODEL',
        'PLATFORM_COLLECT',
      ),
    ]);

    const tenant = await this.db.tenant.create({
      data: { planId: plan.id, name, domain, statusId, paymentModelId },
    });

    return this.toTenantSummary(tenant);
  }

  async getTenants(
    query: TenantListQueryType,
    roleId?: string,
    user?: AuthUser,
  ) {
    await this.assertPlatformSuperAdmin(
      roleId,
      user,
      'Only platform Super Admins can view tenants',
    );

    const { page, limit, skip } = this.paginate(
      query,
      DEFAULT_TENANT_PAGE_SIZE,
    );

    const where = this.buildStatusFilter(query.status);
    const orderBy = this.buildOrderBy(
      query.sort,
      {
        name: 'name',
        id: 'id',
        plan_id: 'planId',
        updated_at: 'updatedAt',
        created_at: 'createdAt',
      },
      { createdAt: 'desc' },
    );

    const [total, tenants] = await Promise.all([
      this.db.tenant.count({ where }),
      this.db.tenant.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          status: { select: { code: true } },
          paymentModel: { select: { code: true } },
        },
      }),
    ]);

    return {
      data: tenants.map((t) => ({
        id: Number(t.id),
        plan_id: Number(t.planId),
        name: t.name,
        status: t.status.code,
        payment_model: t.paymentModel.code,
        domain: t.domain,
        created_at: t.createdAt.toISOString(),
        updated_at: t.updatedAt.toISOString(),
        version: t.version,
      })),
      meta: this.buildMeta(total, page, limit),
    };
  }

  async updateTenant(
    payload: UpdateTenantType,
    roleId: string | undefined,
    tenantIdParam: string,
  ) {
    await this.assertPlatformSuperAdmin(
      roleId,
      undefined,
      'Only platform Super Admins can update tenants',
    );

    const tenantId = BigInt(tenantIdParam);
    const tenantExists = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenantExists) {
      throw new NotFoundException(`Tenant ${tenantIdParam} not found`);
    }

    const plan = await this.findPlanOrFail(payload.plan_id);

    const tenant = await this.db.tenant.update({
      where: { id: tenantId },
      data: {
        planId: plan.id,
        name: payload.name.trim(),
        domain: payload.domain?.trim() || null,
        statusId: BigInt(payload.status_id),
        paymentModelId: BigInt(payload.payment_model_id),
      },
    });

    return this.toTenantSummary(tenant);
  }

  async getTenantDetails(userId: number, id: number) {
    if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(id) || id < 1) {
      throw new BadRequestException('Invalid user ID or tenant ID');
    }

    const user = await this.db.staffUser.findUnique({
      where: { id: BigInt(userId) },
      include: {
        memberships: {
          include: {
            role: { select: { isSystem: true, tenantId: true } },
          },
        },
      },
    });
    if (!user) {
      throw new UnauthorizedException('Authenticated user not found');
    }

    const isPlatformSuperAdmin = user.memberships.some(
      (membership) =>
        membership.tenantId === null &&
        membership.role.isSystem &&
        membership.role.tenantId === null,
    );

    const tenantId = BigInt(id);
    if (!isPlatformSuperAdmin && user.tenantId !== tenantId) {
      throw new UnauthorizedException('User is not assigned to this tenant');
    }

    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      include: {
        plan: { select: { code: true, name: true } },
        status: { select: { code: true } },
        paymentModel: { select: { code: true } },
      },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found`);
    }

    return {
      id: tenant.id.toString(),
      plan_id: tenant.planId.toString(),
      plan_code: tenant.plan.code,
      plan_name: tenant.plan.name,
      name: tenant.name,
      status_id: tenant.statusId.toString(),
      status: tenant.status.code,
      payment_model_id: tenant.paymentModelId.toString(),
      payment_model: tenant.paymentModel.code,
      domain: tenant.domain,
      version: tenant.version,
    };
  }

  // ---------------------------------------------------------------------------
  // Branches
  // ---------------------------------------------------------------------------

  async createBranch(
    payload: CreateBranchType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const tenantId = this.resolveBranchTenantId(cookieTenantId, user);

    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId.toString()} not found`);
    }

    const name = payload.name.trim();

    const duplicate = await this.db.branch.findFirst({
      where: { tenantId, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(
        'Branch with this name already exists for this tenant',
      );
    }

    const branch = await this.db.branch.create({
      data: {
        tenantId,
        code: await this.generateUniqueBranchCode(name),
        name,
        city: payload.city.trim(),
        address: payload.address?.trim() || null,
        phone: payload.phone?.trim() || null,
      },
    });

    return {
      id: branch.id.toString(),
      tenant_id: branch.tenantId.toString(),
      code: branch.code,
      name: branch.name,
      city: branch.city,
      address: branch.address,
      phone: branch.phone,
    };
  }

  async getBranches(
    query: BranchListQueryType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const { page, limit, skip } = this.paginate(query, DEFAULT_PAGE_SIZE);

    const where: {
      tenantId?: bigint;
      OR?: Array<
        | { name: { contains: string; mode: 'insensitive' } }
        | { city: { contains: string; mode: 'insensitive' } }
        | { code: { contains: string; mode: 'insensitive' } }
      >;
    } = {};

    if (user && !user.isSuperAdmin) {
      where.tenantId = this.requireUserTenantId(user);
    } else if (cookieTenantId) {
      where.tenantId = this.parseNumericId(
        cookieTenantId,
        'Invalid tenant ID in cookie',
      );
    }

    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { city: { contains: term, mode: 'insensitive' } },
        { code: { contains: term, mode: 'insensitive' } },
      ];
    }

    const orderBy = this.buildOrderBy(
      query.sort,
      { name: 'name', city: 'city', code: 'code', id: 'id' },
      { id: 'desc' },
    );

    const [total, branches] = await Promise.all([
      this.db.branch.count({ where }),
      this.db.branch.findMany({ where, skip, take: limit, orderBy }),
    ]);

    return {
      data: branches.map((b) => ({
        id: Number(b.id),
        tenant_id: Number(b.tenantId),
        code: b.code,
        name: b.name,
        city: b.city,
        address: b.address,
        phone: b.phone,
      })),
      meta: this.buildMeta(total, page, limit),
    };
  }

  // ---------------------------------------------------------------------------
  // Agents
  // ---------------------------------------------------------------------------

  async createAgent(
    payload: CreateAgentType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const scope = await this.resolveMembershipScope(user, cookieTenantId);
    const { tenantId } = scope;
    if (tenantId === null) {
      throw new UnauthorizedException('Tenant ID is required in cookie');
    }

    const isTenantManager =
      scope.roleId === ROLE_TENANT_ADMIN_ID ||
      scope.roleId === ROLE_OPERATIONS_MANAGER_ID;
    if (!scope.isSuperAdmin && !isTenantManager) {
      throw new ForbiddenException(
        'Only Platform Super Admins, Tenant Admins, and Operations Managers can create agents',
      );
    }

    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId.toString()} not found`);
    }

    let branchId = await this.resolveAgentBranchId(payload.branch_id, tenantId);
    if (scope.branchId !== null && !scope.isSuperAdmin) {
      if (branchId !== null && branchId !== scope.branchId) {
        throw new ForbiddenException(
          'You can only manage agents of your own branch',
        );
      }
      branchId = scope.branchId;
    }

    const name = payload.name.trim();
    const email = payload.email?.trim().toLowerCase() || null;

    const existingAgent = await this.findAgentForUpdate(payload.id, tenantId);
    await this.assertAgentIsUnique(tenantId, name, email, existingAgent?.id);

    const statusId =
      existingAgent && payload.status_id === undefined
        ? existingAgent.statusId
        : await this.resolveAgentStatusId(payload.status_id);

    const agentData = {
      branchId,
      name,
      phone: payload.phone?.trim() || null,
      email,
      creditLimit: BigInt(payload.credit_limit),
      currentBalance: BigInt(payload.current_balance),
      commissionRate: payload.commission_rate.toFixed(2),
      statusId,
    };
    const include = { status: { select: { code: true } } };

    const agent = existingAgent
      ? await this.db.agent.update({
          where: { id: existingAgent.id },
          data: agentData,
          include,
        })
      : await this.db.agent.create({
          data: { tenantId, ...agentData },
          include,
        });

    return {
      id: agent.id.toString(),
      tenant_id: agent.tenantId.toString(),
      name: agent.name,
      status: agent.status.code,
    };
  }

  async getAgents(
    query: AgentListQueryType,
    cookieTenantId?: string,
    user?: AuthUser,
  ) {
    const { page, limit, skip } = this.paginate(query, DEFAULT_PAGE_SIZE);
    const scope = await this.resolveMembershipScope(user, cookieTenantId);

    const where: {
      tenantId?: bigint;
      branchId?: bigint;
      statusId?: bigint;
      status?: { code: string };
      OR?: Array<
        | { name: { contains: string; mode: 'insensitive' } }
        | { email: { contains: string; mode: 'insensitive' } }
        | { phone: { contains: string; mode: 'insensitive' } }
      >;
    } = this.buildStatusFilter(query.status);

    if (scope.tenantId !== null) {
      where.tenantId = scope.tenantId;
    }

    if (scope.branchId !== null && !scope.isSuperAdmin) {
      where.branchId = scope.branchId;
    } else if (query.branch_id !== undefined) {
      where.branchId = BigInt(query.branch_id);
    }

    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        { phone: { contains: term, mode: 'insensitive' } },
      ];
    }

    const orderBy = this.buildOrderBy(
      query.sort,
      {
        name: 'name',
        credit_limit: 'creditLimit',
        current_balance: 'currentBalance',
        commission_rate: 'commissionRate',
        id: 'id',
      },
      { id: 'desc' },
    );

    const [total, agents] = await Promise.all([
      this.db.agent.count({ where }),
      this.db.agent.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          status: { select: { code: true } },
          branch: { select: { name: true } },
        },
      }),
    ]);

    return {
      data: agents.map((a) => ({
        id: Number(a.id),
        tenant_id: Number(a.tenantId),
        branch_id: a.branchId !== null ? Number(a.branchId) : null,
        branch_name: a.branch?.name ?? null,
        name: a.name,
        phone: a.phone,
        email: a.email,
        credit_limit: Number(a.creditLimit),
        current_balance: Number(a.currentBalance),
        commission_rate: Number(a.commissionRate),
        status_id: Number(a.statusId),
        status: a.status.code,
      })),
      meta: this.buildMeta(total, page, limit),
    };
  }

  // ---------------------------------------------------------------------------
  // Authorization & scope helpers
  // ---------------------------------------------------------------------------

  /**
   * Ensures the caller holds a platform-level system role.
   * When `user` is supplied it must additionally be flagged as super admin.
   */
  private async assertPlatformSuperAdmin(
    roleId: string | undefined,
    user: AuthUser | undefined,
    forbiddenMessage: string,
  ): Promise<void> {
    if (user && !user.isSuperAdmin) {
      throw new ForbiddenException(forbiddenMessage);
    }

    const trimmedRoleId = roleId?.trim();
    if (!trimmedRoleId) {
      throw new UnauthorizedException('Authentication required');
    }

    const role = await this.db.role.findUnique({
      where: { id: this.parseNumericId(trimmedRoleId, 'Invalid role ID') },
    });
    if (!role || !role.isSystem || role.tenantId !== null) {
      throw new ForbiddenException(forbiddenMessage);
    }
  }

  /**
   * Resolves tenant/branch/role from the user's active Membership.
   * Super admins without a tenant membership fall back to the tenant_id
   * cookie; if that is absent too, `tenantId` is null (all tenants).
   */
  private async resolveMembershipScope(
    user: AuthUser | undefined,
    cookieTenantId?: string,
  ) {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    const membership = await this.db.membership.findFirst({
      where: {
        staffUserId: BigInt(user.id),
        statusId: ACTIVE_MEMBERSHIP_STATUS_ID,
      },
      orderBy: { id: 'asc' },
      select: { tenantId: true, branchId: true, roleId: true },
    });

    let tenantId = membership?.tenantId ?? null;
    if (tenantId === null) {
      if (!user.isSuperAdmin) {
        throw new ForbiddenException('User is not assigned to a tenant');
      }
      const fromCookie = cookieTenantId?.trim();
      if (fromCookie) {
        tenantId = this.parseNumericId(fromCookie, 'Invalid tenant ID');
      }
    }

    return {
      isSuperAdmin:
        user.isSuperAdmin || membership?.roleId === ROLE_SUPER_ADMIN_ID,
      tenantId,
      branchId: membership?.branchId ?? null,
      roleId: membership?.roleId ?? null,
    };
  }

  /** Tenant admins use their own tenant; super admins must pass it via cookie. */
  private resolveBranchTenantId(
    cookieTenantId?: string,
    user?: AuthUser,
  ): bigint {
    if (user && !user.isSuperAdmin) {
      return this.requireUserTenantId(user);
    }

    const fromCookie = cookieTenantId?.trim();
    if (!fromCookie) {
      throw new UnauthorizedException('Tenant ID is required in cookie');
    }
    return this.parseNumericId(fromCookie, 'Invalid tenant ID');
  }

  private requireUserTenantId(user: AuthUser): bigint {
    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to a tenant');
    }
    return BigInt(user.tenantId);
  }

  // ---------------------------------------------------------------------------
  // Lookup & entity helpers
  // ---------------------------------------------------------------------------

  private async findPlanOrFail(planId: number) {
    const plan = await this.db.plan.findUnique({
      where: { id: BigInt(planId) },
    });
    if (!plan) {
      throw new NotFoundException(`Plan ${planId} not found`);
    }
    return plan;
  }

  private async findLookupId(
    lookupMstId: number,
    groupCode: string,
    code: string,
  ): Promise<bigint> {
    const group = await this.db.lookupMst.findUnique({
      where: { id: lookupMstId },
    });
    if (!group) {
      throw new NotFoundException(`Lookup group ${groupCode} not found`);
    }

    const detail = await this.db.lookupDtl.findFirst({
      where: { lookupMstId: group.id, code },
    });
    if (!detail) {
      throw new NotFoundException(`Lookup ${groupCode}.${code} not found`);
    }
    return detail.id;
  }

  private async resolveAgentStatusId(statusId?: number): Promise<bigint> {
    if (statusId !== undefined) {
      const status = await this.db.lookupDtl.findUnique({
        where: { id: BigInt(statusId) },
        include: { lookupMst: { select: { code: true } } },
      });
      if (!status || status.lookupMst.code !== 'AGENT_STATUS') {
        throw new NotFoundException(`Agent status ${statusId} not found`);
      }
      return status.id;
    }

    const activeStatus = await this.db.lookupDtl.findFirst({
      where: { code: 'ACTIVE', lookupMst: { code: 'AGENT_STATUS' } },
      select: { id: true },
    });
    if (!activeStatus) {
      throw new NotFoundException('Lookup AGENT_STATUS.ACTIVE not found');
    }
    return activeStatus.id;
  }

  private async resolveAgentBranchId(
    branchId: number | null | undefined,
    tenantId: bigint,
  ): Promise<bigint | null> {
    if (branchId === undefined || branchId === null) {
      return null;
    }

    const branch = await this.db.branch.findUnique({
      where: { id: BigInt(branchId) },
      select: { id: true, tenantId: true },
    });
    if (!branch) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }
    if (branch.tenantId !== tenantId) {
      throw new ForbiddenException('Branch does not belong to this tenant');
    }
    return branch.id;
  }

  /** Returns the agent being updated, or null when creating a new one. */
  private async findAgentForUpdate(
    agentId: number | null | undefined,
    tenantId: bigint,
  ) {
    if (agentId === undefined || agentId === null) {
      return null;
    }

    const agent = await this.db.agent.findUnique({
      where: { id: BigInt(agentId) },
      select: { id: true, tenantId: true, statusId: true },
    });
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found`);
    }
    if (agent.tenantId !== tenantId) {
      throw new ForbiddenException('Agent does not belong to this tenant');
    }
    return agent;
  }

  private async assertAgentIsUnique(
    tenantId: bigint,
    name: string,
    email: string | null,
    excludeAgentId?: bigint,
  ): Promise<void> {
    const duplicate = await this.db.agent.findFirst({
      where: {
        tenantId,
        ...(excludeAgentId ? { id: { not: excludeAgentId } } : {}),
        OR: [
          { name: { equals: name, mode: 'insensitive' } },
          ...(email
            ? [{ email: { equals: email, mode: 'insensitive' as const } }]
            : []),
        ],
      },
      select: { id: true, name: true },
    });
    if (!duplicate) {
      return;
    }

    const field =
      duplicate.name.toLowerCase() === name.toLowerCase() ? 'name' : 'email';
    throw new ConflictException(
      `Agent with this ${field} already exists for this tenant`,
    );
  }

  private async generateUniqueBranchCode(name: string): Promise<string> {
    const slug =
      name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, BRANCH_CODE_SLUG_LENGTH) || 'BRN';

    for (let attempt = 0; attempt < BRANCH_CODE_MAX_ATTEMPTS; attempt++) {
      const code = `${slug}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const existing = await this.db.branch.findFirst({
        where: { code },
        select: { id: true },
      });
      if (!existing) {
        return code;
      }
    }

    return `${slug}-${Date.now().toString(36).toUpperCase()}`;
  }

  // ---------------------------------------------------------------------------
  // Query & mapping helpers
  // ---------------------------------------------------------------------------

  private toTenantSummary(tenant: { id: bigint; planId: bigint; name: string }) {
    return {
      id: tenant.id.toString(),
      planId: tenant.planId.toString(),
      name: tenant.name,
    };
  }

  private paginate(
    query: { page?: number; limit?: number },
    defaultLimit: number,
  ) {
    const page = query.page || 1;
    const limit = query.limit || defaultLimit;
    return { page, limit, skip: (page - 1) * limit };
  }

  private buildMeta(total: number, page: number, limit: number) {
    return { total, page, limit, pages: Math.ceil(total / limit) || 1 };
  }

  /** Accepts either a numeric status id or a status code (case-insensitive). */
  private buildStatusFilter(status?: string): {
    statusId?: bigint;
    status?: { code: string };
  } {
    const trimmed = status?.trim();
    if (!trimmed) {
      return {};
    }
    return /^\d+$/.test(trimmed)
      ? { statusId: BigInt(trimmed) }
      : { status: { code: trimmed.toUpperCase() } };
  }

  /**
   * Builds a Prisma `orderBy` from a `field:direction` string.
   * `fieldMap` maps API field names (snake_case) to model fields; the
   * camelCase spelling of each API field is also accepted.
   */
  private buildOrderBy(
    sort: string | undefined,
    fieldMap: SortFieldMap,
    fallback: Record<string, SortDirection>,
  ): Record<string, SortDirection> {
    if (!sort) {
      return fallback;
    }

    const [rawField = '', rawDirection] = sort.split(':');
    const direction: SortDirection =
      rawDirection?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    const field = rawField.toLowerCase();

    for (const [apiField, modelField] of Object.entries(fieldMap)) {
      if (field === apiField || field === apiField.replaceAll('_', '')) {
        return { [modelField]: direction };
      }
    }

    const [defaultField] = Object.keys(fallback);
    return { [defaultField]: direction };
  }

  private parseNumericId(value: string, errorMessage: string): bigint {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new BadRequestException(errorMessage);
    }
    return BigInt(trimmed);
  }
}
