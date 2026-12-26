import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type {
  CreateRoleSchema,
  CreateStaffUserSchema,
  RoleListQuerySchema,
  StaffUserListQuerySchema,
  UpdateRoleSchema,
} from '../dto/staff-user.dto.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { FEATURE_STATUS_ACTIVE } from '../../auth/nav-menu.service.js';
import {
  applyOverrides,
  hasPermission,
} from '../feature-access/effective-access.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { AuthService } from '../../auth/auth.service.js';

const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
const PLATFORM_SUPER_ADMIN_ROLE_ID = 1n;
const PLATFORM_SUPER_ADMIN_ROLE_NAME = 'platform super admin';
const TENANT_ADMIN_ROLE_NAME = 'tenant admin';
const STAFF_MANAGE_PERMISSION = 'staff.manage';
const ACTIVE_STATUS_CODE = 'ACTIVE';
const STAFF_STATUS_LOOKUP_CODE = 'STAFF_STATUS';
const PASSWORD_SALT_ROUNDS = 10;
const ROLE_MANAGE_DENIED =
  'Only a tenant admin can manage roles for that tenant';

const ROLE_SELECT = {
  id: true,
  tenantId: true,
  name: true,
  isSystem: true,
  tenant: { select: { name: true } },
  rolePermissions: {
    select: { permission: { select: { id: true, code: true } } },
    orderBy: { permission: { code: 'asc' } },
  },
  roleFeatures: { select: { featureId: true }, orderBy: { featureId: 'asc' } },
  _count: { select: { memberships: true } },
} satisfies Prisma.RoleSelect;

type RoleRow = Prisma.RoleGetPayload<{ select: typeof ROLE_SELECT }>;

/** Grants to write; `undefined` leaves that kind untouched. */
interface RoleGrants {
  permissions?: bigint[];
  features?: bigint[];
}

interface StaffUserRow {
  id: bigint;
  email: string | null;
  phone: string | null;
  fullName: string;
  tenantId: bigint | null;
  tenant: { name: string } | null;
  statusId: bigint;
  status: { code: string };
  mfaEnabled: boolean;
  createdAt: Date;
}

@Injectable()
export class StaffUsersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
  ) {}

  // ---------------------------------------------------------------------------
  // Another account's sign-in: suspend, reset password, reset MFA
  // ---------------------------------------------------------------------------

  async setStatus(id: number, status: 'ACTIVE' | 'SUSPENDED', user: AuthUser) {
    const targetId = await this.assertCanControlAccount(id, user);
    const lookup = await this.db.lookupDtl.findFirst({
      where: { code: status, lookupMst: { code: STAFF_STATUS_LOOKUP_CODE } },
      select: { id: true },
    });
    if (!lookup) {
      throw new NotFoundException(`Staff status ${status} not found`);
    }
    await this.db.staffUser.update({
      where: { id: targetId },
      data: { statusId: lookup.id },
    });
    await this.auth.endSessions(targetId.toString());
  }

  async resetPassword(id: number, password: string, user: AuthUser) {
    const targetId = await this.assertCanControlAccount(id, user);
    await this.db.staffUser.update({
      where: { id: targetId },
      data: {
        passwordHash: await bcrypt.hash(password, PASSWORD_SALT_ROUNDS),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
    await this.auth.endSessions(targetId.toString());
  }

  /** For a lost phone: the owner signs in with the password and enrols again. */
  async resetMfa(id: number, user: AuthUser) {
    const targetId = await this.assertCanControlAccount(id, user);
    await this.db.staffUser.update({
      where: { id: targetId },
      data: { mfaEnabled: false, mfaSecret: null, mfaLastStep: null },
    });
    await this.auth.endSessions(targetId.toString());
  }

  /**
   * Taking over an account is as good as holding its roles, so the caller may
   * only control accounts that have no more access than their own.
   */
  private async assertCanControlAccount(
    id: number,
    user: AuthUser | undefined,
  ): Promise<bigint> {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    const targetId = BigInt(id);
    if (targetId === BigInt(user.id)) {
      throw new ForbiddenException(
        'Use your own account settings to change your sign-in',
      );
    }
    const tenantId = user.tenantId ? BigInt(user.tenantId) : null;
    const target = await this.db.staffUser.findUnique({
      where: { id: targetId },
      select: {
        tenantId: true,
        memberships: {
          select: { tenantId: true, roleId: true, statusId: true },
        },
      },
    });
    const notFound = new NotFoundException(`Staff user ${id} not found`);
    if (!target) {
      throw notFound;
    }
    if (user.isSuperAdmin) {
      return targetId;
    }

    // Anyone outside the caller's company does not exist for them.
    if (
      tenantId === null ||
      (target.tenantId !== tenantId &&
        !target.memberships.some((m) => m.tenantId === tenantId)) ||
      target.memberships.some((m) => m.tenantId !== tenantId)
    ) {
      throw notFound;
    }
    const denied = new ForbiddenException(
      'You cannot manage an account with more access than your own',
    );
    const caller = await this.assertCanManageTenantStaff(
      BigInt(user.id),
      tenantId,
      'Only a tenant admin can manage accounts for that tenant',
      STAFF_MANAGE_PERMISSION,
    );
    if (!caller.isTenantAdmin) {
      for (const membership of target.memberships) {
        if (membership.statusId !== ACTIVE_MEMBERSHIP_STATUS_ID) continue;
        try {
          await this.assertRoleWithinOwnAccess(membership.roleId, {
            userId: user.id,
            roleId: caller.ownRoleId,
            tenantId,
          });
        } catch (error) {
          throw error instanceof ForbiddenException ? denied : error;
        }
      }
    }
    return targetId;
  }

  async getStaffUsers(query: StaffUserListQuerySchema, user: AuthUser) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    await this.assertCanViewStaff(user);
    const tenantId = this.resolveListTenantId(query.tenant_id, user);
    const status = query.status?.trim();
    const { page, limit } = query;

    const where: Prisma.StaffUserWhereInput = {};
    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ];
    }
    if (tenantId !== undefined) {
      where.tenantId = tenantId;
    }
    if (query.status_id !== undefined) {
      where.statusId = BigInt(query.status_id);
    }
    if (status) {
      where.status = { code: status.toUpperCase() };
    }

    const [total, staffUsers] = await Promise.all([
      this.db.staffUser.count({ where }),
      this.db.staffUser.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.parseSort(query.sort),
        select: {
          id: true,
          email: true,
          phone: true,
          fullName: true,
          tenantId: true,
          statusId: true,
          mfaEnabled: true,
          createdAt: true,
          status: { select: { code: true } },
          tenant: { select: { name: true } },
        },
      }),
    ]);

    return {
      data: staffUsers.map((staffUser) => this.toListItem(staffUser)),
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        can_create: await this.canCreateStaff(user),
      },
    };
  }

  /** Staff accounts and roles are for those who manage staff or roles. */
  private async assertCanViewStaff(user: AuthUser | undefined): Promise<void> {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    if (user.isSuperAdmin) return;
    const subject = {
      userId: user.id,
      roleId: user.roleId,
      tenantId: user.tenantId,
    };
    if (
      !(await hasPermission(this.db, subject, STAFF_MANAGE_PERMISSION)) &&
      !(await hasPermission(this.db, subject, 'role.manage'))
    ) {
      throw new ForbiddenException(
        `Missing permission: ${STAFF_MANAGE_PERMISSION}`,
      );
    }
  }

  /** Whether POST /staff-users would accept this user for their own tenant (drives the Add button). */
  private async canCreateStaff(user: AuthUser): Promise<boolean> {
    try {
      // Platform super admins need no tenant; the check passes with null.
      await this.assertCanManageTenantStaff(
        BigInt(user.id),
        user.tenantId ? BigInt(user.tenantId) : null,
        undefined,
        STAFF_MANAGE_PERMISSION,
      );
      return true;
    } catch (error) {
      if (
        error instanceof ForbiddenException ||
        error instanceof BadRequestException
      ) {
        return false;
      }
      throw error;
    }
  }

  async createStaffUser(
    payload: CreateStaffUserSchema,
    user: AuthUser,
    cookieTenantId?: string,
  ) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    const creatorId = user.id;

    const tenantId = this.resolveCreateTenantId(payload, user, cookieTenantId);
    const { isPlatformSuperAdmin, isTenantAdmin, ownRoleId } =
      await this.assertCanManageTenantStaff(
        BigInt(creatorId),
        tenantId,
        undefined,
        STAFF_MANAGE_PERMISSION,
      );

    // Only a platform super admin may create a user without a tenant.
    if (tenantId !== null) {
      await this.assertTenantExists(tenantId, Number(tenantId));
    } else {
      if (payload.branch_id !== undefined && payload.branch_id !== null) {
        throw new BadRequestException('A branch requires a tenant');
      }
      // A user with no tenant is platform staff, so only the platform role fits.
      if (BigInt(payload.role_id) !== PLATFORM_SUPER_ADMIN_ROLE_ID) {
        throw new BadRequestException(
          'A user without a tenant must have the platform super admin role',
        );
      }
    }

    const email = payload.email.trim().toLowerCase();
    await this.assertEmailAvailable(email);

    const statusId = await this.resolveStaffStatusId(payload.status);
    const roleId = await this.resolveAssignableRoleId(
      payload.role_id,
      tenantId,
      isPlatformSuperAdmin,
    );
    // `staff.manage` alone must not hand out more access than its holder has.
    if (!isPlatformSuperAdmin && !isTenantAdmin) {
      await this.assertRoleWithinOwnAccess(roleId, {
        userId: creatorId,
        roleId: ownRoleId,
        tenantId: tenantId!,
      });
    }
    const branchId = await this.resolveBranchId(payload.branch_id, tenantId);

    const passwordHash = await bcrypt.hash(
      payload.password,
      PASSWORD_SALT_ROUNDS,
    );

    const { staffUser, membership } = await this.db
      .$transaction(async (tx) => {
        const createdStaffUser = await tx.staffUser.create({
          data: {
            email,
            phone: payload.phone.trim(),
            fullName: payload.full_name.trim(),
            passwordHash,
            mfaEnabled: false,
            statusId,
            tenantId,
            createdById: BigInt(creatorId),
          },
          include: { status: { select: { code: true } } },
        });

        const createdMembership = await tx.membership.create({
          data: {
            staffUserId: createdStaffUser.id,
            tenantId,
            branchId,
            roleId,
            statusId: ACTIVE_MEMBERSHIP_STATUS_ID,
          },
        });

        return { staffUser: createdStaffUser, membership: createdMembership };
      })
      .catch((error: unknown) => {
        // Two creates with the same email can both pass assertEmailAvailable; the unique index decides.
        if ((error as { code?: string } | null)?.code === 'P2002') {
          throw new ConflictException(
            'Staff user with this email already exists',
          );
        }
        throw error;
      });

    return {
      id: staffUser.id.toString(),
      email: staffUser.email,
      phone: staffUser.phone,
      full_name: staffUser.fullName,
      tenant_id: staffUser.tenantId?.toString() ?? null,
      branch_id: membership.branchId?.toString() ?? null,
      role_id: membership.roleId.toString(),
      status_id: staffUser.statusId.toString(),
      status: staffUser.status.code,
      mfa_enabled: staffUser.mfaEnabled,
      created_at: staffUser.createdAt.toISOString(),
    };
  }

  async getRoles(query: RoleListQuerySchema, user: AuthUser) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    await this.assertCanViewStaff(user);
    const tenantId = this.resolveListTenantId(query.tenant_id, user);
    const name = query.name?.trim();

    const roles = await this.db.role.findMany({
      where: {
        // System roles are shared by every tenant.
        ...(tenantId !== undefined && {
          OR: [{ tenantId }, { tenantId: null }],
        }),
        ...(name && { name: { contains: name, mode: 'insensitive' } }),
        // Tenant users can neither hold nor assign the platform role.
        ...(!user.isSuperAdmin && {
          id: { not: PLATFORM_SUPER_ADMIN_ROLE_ID },
        }),
      },
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      select: ROLE_SELECT,
    });
    return roles.map((role) => this.toRoleItem(role));
  }

  async getRole(id: number, user: AuthUser) {
    await this.assertCanViewStaff(user);
    const role = await this.findVisibleRole(BigInt(id), user);
    return this.toRoleItem(role);
  }

  async createRole(payload: CreateRoleSchema, user: AuthUser) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    const tenantId = BigInt(payload.tenant_id);
    const { isPlatformSuperAdmin } = await this.assertCanManageTenantStaff(
      BigInt(user.id),
      tenantId,
      ROLE_MANAGE_DENIED,
    );
    await this.assertTenantExists(tenantId, payload.tenant_id);

    const name = payload.name.trim();
    await this.assertRoleNameAvailable(name, tenantId);
    const grants = await this.resolveRoleGrants(
      payload.permission_ids,
      payload.feature_ids,
      user,
      isPlatformSuperAdmin,
    );

    const role = await this.db.$transaction(async (tx) => {
      const created = await tx.role.create({
        data: { name, tenantId, isSystem: false },
        select: { id: true },
      });
      await this.writeRoleGrants(tx, created.id, grants, false);
      return tx.role.findUniqueOrThrow({
        where: { id: created.id },
        select: ROLE_SELECT,
      });
    });
    return this.toRoleItem(role);
  }

  async updateRole(id: number, payload: UpdateRoleSchema, user: AuthUser) {
    const role = await this.findEditableRole(BigInt(id), user);
    const { isPlatformSuperAdmin } = await this.assertCanManageTenantStaff(
      BigInt(user.id),
      role.tenantId,
      ROLE_MANAGE_DENIED,
    );

    const name = payload.name?.trim();
    if (name && name.toLowerCase() !== role.name.toLowerCase()) {
      await this.assertRoleNameAvailable(name, role.tenantId, role.id);
    }
    const grants = await this.resolveRoleGrants(
      payload.permission_ids,
      payload.feature_ids,
      user,
      isPlatformSuperAdmin,
    );

    const updated = await this.db.$transaction(async (tx) => {
      if (name) {
        await tx.role.update({ where: { id: role.id }, data: { name } });
      }
      await this.writeRoleGrants(tx, role.id, grants, true);
      return tx.role.findUniqueOrThrow({
        where: { id: role.id },
        select: ROLE_SELECT,
      });
    });
    return this.toRoleItem(updated);
  }

  async deleteRole(id: number, user: AuthUser) {
    const role = await this.findEditableRole(BigInt(id), user);
    await this.assertCanManageTenantStaff(
      BigInt(user.id),
      role.tenantId,
      ROLE_MANAGE_DENIED,
    );

    if (role._count.memberships > 0) {
      throw new ConflictException(
        'Role is assigned to staff users; reassign them before deleting it',
      );
    }

    // role_features cascades on delete; role_permission does not.
    await this.db.$transaction([
      this.db.rolePermission.deleteMany({ where: { roleId: role.id } }),
      this.db.role.delete({ where: { id: role.id } }),
    ]);
    return { id: role.id.toString() };
  }

  /** A role the user may see: system roles, or roles of their own tenant. */
  private async findVisibleRole(id: bigint, user: AuthUser) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    const role = await this.db.role.findUnique({
      where: { id },
      select: ROLE_SELECT,
    });
    const visible =
      role !== null &&
      (user.isSuperAdmin ||
        role.tenantId === null ||
        (user.tenantId !== null && role.tenantId === BigInt(user.tenantId)));
    if (!role || !visible) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    return role;
  }

  /** Only a tenant's custom roles can be changed or removed. */
  private async findEditableRole(id: bigint, user: AuthUser) {
    const role = await this.findVisibleRole(id, user);
    if (role.isSystem || role.tenantId === null) {
      throw new ForbiddenException('System roles cannot be changed');
    }
    return { ...role, tenantId: role.tenantId };
  }

  private async assertRoleNameAvailable(
    name: string,
    tenantId: bigint,
    exceptId?: bigint,
  ): Promise<void> {
    const existing = await this.db.role.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        OR: [{ tenantId }, { tenantId: null }],
        ...(exceptId !== undefined && { id: { not: exceptId } }),
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Role "${name}" already exists`);
    }
  }

  /**
   * Checks the requested ids exist and, for anyone but a platform super admin,
   * that the user's own role holds every permission and feature handed out
   * (no privilege escalation). `undefined` means "leave as is".
   */
  private async resolveRoleGrants(
    permissionIds: number[] | undefined,
    featureIds: number[] | undefined,
    user: AuthUser,
    isPlatformSuperAdmin: boolean,
  ): Promise<RoleGrants> {
    const permissions = permissionIds?.map(BigInt);
    const features = featureIds?.map(BigInt);
    const ownRoleId = user.roleId ? BigInt(user.roleId) : null;
    if (!isPlatformSuperAdmin && !ownRoleId) {
      if (permissions?.length || features?.length) {
        throw new ForbiddenException('User has no role to grant from');
      }
    }
    const fromOwnRole = !isPlatformSuperAdmin && ownRoleId !== null;

    if (permissions?.length) {
      const found = await this.db.permission.findMany({
        where: {
          id: { in: permissions },
          ...(fromOwnRole && {
            rolePermissions: { some: { roleId: ownRoleId } },
          }),
        },
        select: { id: true },
      });
      this.assertAllFound(permissions, found, 'Permission');
    }

    if (features?.length) {
      const found = await this.db.features.findMany({
        where: {
          id: { in: features },
          status: FEATURE_STATUS_ACTIVE,
          ...(fromOwnRole && { roleFeatures: { some: { roleId: ownRoleId } } }),
        },
        select: { id: true },
      });
      this.assertAllFound(features, found, 'Feature');
    }

    return { permissions, features };
  }

  private assertAllFound(
    requested: bigint[],
    found: { id: bigint }[],
    label: string,
  ): void {
    const ok = new Set(found.map((row) => row.id));
    const missing = requested.filter((id) => !ok.has(id));
    if (missing.length) {
      throw new ForbiddenException(
        `${label} ${missing.join(', ')} not found or not yours to grant`,
      );
    }
  }

  private async writeRoleGrants(
    tx: Prisma.TransactionClient,
    roleId: bigint,
    grants: RoleGrants,
    replace: boolean,
  ): Promise<void> {
    if (grants.permissions) {
      if (replace) {
        await tx.rolePermission.deleteMany({ where: { roleId } });
      }
      if (grants.permissions.length) {
        await tx.rolePermission.createMany({
          data: grants.permissions.map((permissionId) => ({
            roleId,
            permissionId,
          })),
        });
      }
    }
    if (grants.features) {
      if (replace) {
        await tx.roleFeatures.deleteMany({ where: { roleId } });
      }
      if (grants.features.length) {
        await tx.roleFeatures.createMany({
          data: grants.features.map((featureId) => ({ roleId, featureId })),
        });
      }
    }
  }

  private toRoleItem(role: RoleRow) {
    return {
      id: role.id.toString(),
      tenant_id: role.tenantId?.toString() ?? null,
      tenant_name: role.tenant?.name ?? null,
      name: role.name,
      is_system: role.isSystem,
      member_count: role._count.memberships,
      permissions: role.rolePermissions.map(({ permission }) => ({
        id: permission.id.toString(),
        code: permission.code,
      })),
      feature_ids: role.roleFeatures.map(({ featureId }) =>
        featureId.toString(),
      ),
    };
  }

  /** Super admins may list any tenant; everyone else is limited to their own. */
  private resolveListTenantId(
    requestedTenantId: number | undefined,
    user: AuthUser,
  ): bigint | undefined {
    const requested =
      requestedTenantId !== undefined ? BigInt(requestedTenantId) : undefined;
    if (user.isSuperAdmin) {
      return requested;
    }

    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to a tenant');
    }
    const own = BigInt(user.tenantId);
    if (requested !== undefined && requested !== own) {
      throw new ForbiddenException('User cannot list staff for this tenant');
    }
    return own;
  }

  /**
   * Super admins name the tenant in the payload (none = platform-level user).
   * Everyone else acts on their own tenant, taken from the tenant_id cookie
   * (or their membership when no cookie is sent); a payload or cookie naming
   * another tenant is refused.
   */
  private resolveCreateTenantId(
    payload: CreateStaffUserSchema,
    user: AuthUser,
    cookieTenantId?: string,
  ): bigint | null {
    if (user.isSuperAdmin) {
      return payload.tenant_id != null ? BigInt(payload.tenant_id) : null;
    }
    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to a tenant');
    }
    const own = BigInt(user.tenantId);
    const cookie = cookieTenantId?.trim();
    if (cookie && !/^\d+$/.test(cookie)) {
      throw new BadRequestException('Invalid tenant_id cookie');
    }
    const requested = [cookie ? BigInt(cookie) : undefined, payload.tenant_id]
      .filter((v) => v !== undefined && v !== null)
      .map((v) => BigInt(v as string | number | bigint));
    if (requested.some((id) => id !== own)) {
      throw new ForbiddenException(
        'You cannot create staff for another tenant',
      );
    }
    return own;
  }

  /**
   * The creator must be an active platform super admin, or an active tenant
   * admin of the target tenant.
   */
  private async assertCanManageTenantStaff(
    creatorId: bigint,
    tenantId: bigint | null,
    deniedMessage = 'Only a tenant admin can create staff for that tenant',
    /** A tenant user holding this permission on their role also passes. */
    permission?: string,
  ): Promise<{
    isPlatformSuperAdmin: boolean;
    isTenantAdmin: boolean;
    ownRoleId: bigint | null;
  }> {
    const creator = await this.db.staffUser.findUnique({
      where: { id: creatorId },
      include: {
        memberships: {
          include: {
            role: {
              select: {
                name: true,
                isSystem: true,
                tenantId: true,
              },
            },
            status: { select: { code: true } },
          },
        },
      },
    });
    if (!creator) {
      throw new UnauthorizedException('Authenticated user not found');
    }

    const activeMemberships = creator.memberships.filter(
      (membership) => membership.status.code === ACTIVE_STATUS_CODE,
    );

    const isPlatformSuperAdmin = activeMemberships.some(
      (membership) =>
        membership.tenantId === null &&
        membership.role.isSystem &&
        membership.role.tenantId === null &&
        membership.role.name.toLowerCase() === PLATFORM_SUPER_ADMIN_ROLE_NAME,
    );
    const ownRoleId =
      activeMemberships.find((m) => m.tenantId === tenantId)?.roleId ?? null;
    const isTenantAdmin =
      tenantId !== null &&
      activeMemberships.some(
        (membership) =>
          membership.tenantId === tenantId &&
          membership.role.name.trim().toLowerCase() === TENANT_ADMIN_ROLE_NAME,
      );

    // Or the permission, from the role or from a granted feature.
    let hasGrant = false;
    if (!isPlatformSuperAdmin && !isTenantAdmin && permission && tenantId) {
      const own = activeMemberships.find((m) => m.tenantId === tenantId);
      hasGrant =
        own !== undefined &&
        (await hasPermission(
          this.db,
          { userId: creatorId, roleId: own.roleId, tenantId },
          permission,
        ));
    }

    if (!isPlatformSuperAdmin && tenantId === null) {
      throw new BadRequestException('Tenant is required');
    }
    if (!isPlatformSuperAdmin && !isTenantAdmin && !hasGrant) {
      throw new ForbiddenException(deniedMessage);
    }
    return { isPlatformSuperAdmin, isTenantAdmin, ownRoleId };
  }

  private async assertTenantExists(
    tenantId: bigint,
    requestedId: number,
  ): Promise<void> {
    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${requestedId} not found`);
    }
  }

  private async assertEmailAvailable(email: string): Promise<void> {
    const existing = await this.db.staffUser.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Staff user with this email already exists');
    }
  }

  private async resolveStaffStatusId(statusId: number): Promise<bigint> {
    const status = await this.db.lookupDtl.findUnique({
      where: { id: BigInt(statusId) },
      include: { lookupMst: { select: { code: true } } },
    });
    if (!status || status.lookupMst.code !== STAFF_STATUS_LOOKUP_CODE) {
      throw new NotFoundException(`Staff status ${statusId} not found`);
    }
    return status.id;
  }

  private async resolveAssignableRoleId(
    requestedRoleId: number,
    tenantId: bigint | null,
    isPlatformSuperAdmin: boolean,
  ): Promise<bigint> {
    const role = await this.db.role.findUnique({
      where: { id: BigInt(requestedRoleId) },
      select: { id: true, tenantId: true },
    });
    if (!role) {
      throw new NotFoundException(`Role ${requestedRoleId} not found`);
    }
    if (role.tenantId !== null && role.tenantId !== tenantId) {
      throw new ForbiddenException('Role does not belong to this tenant');
    }
    if (!isPlatformSuperAdmin && role.id === PLATFORM_SUPER_ADMIN_ROLE_ID) {
      throw new ForbiddenException(
        'Only a platform super admin can assign this role',
      );
    }
    return role.id;
  }

  /**
   * Every permission the role carries (its own and its screens', as the company
   * sees them) must be held by the caller. Tenant Admin is refused outright:
   * the role's name alone unlocks role management.
   */
  private async assertRoleWithinOwnAccess(
    roleId: bigint,
    creator: { userId: string; roleId: bigint | null; tenantId: bigint },
  ): Promise<void> {
    const { tenantId } = creator;
    const role = await this.db.role.findUniqueOrThrow({
      where: { id: roleId },
      select: {
        name: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
        roleFeatures: { select: { featureId: true } },
        tenantOverrides: {
          where: { tenantId },
          select: { featureId: true, isGranted: true },
        },
      },
    });
    const denied = new ForbiddenException(
      'You cannot assign a role with more access than your own',
    );
    if (role.name.trim().toLowerCase() === TENANT_ADMIN_ROLE_NAME) {
      throw denied;
    }

    const screens = await this.db.features.findMany({
      where: {
        id: {
          in: applyOverrides(
            role.roleFeatures.map((g) => g.featureId),
            role.tenantOverrides,
          ),
        },
        status: FEATURE_STATUS_ACTIVE,
        permissionCode: { not: null },
      },
      select: { permissionCode: true },
    });
    const codes = new Set([
      ...role.rolePermissions.map((p) => p.permission.code),
      ...screens.map((f) => f.permissionCode!),
    ]);
    for (const code of codes) {
      if (!(await hasPermission(this.db, creator, code))) {
        throw denied;
      }
    }
  }

  private async resolveBranchId(
    requestedBranchId: number | null | undefined,
    tenantId: bigint | null,
  ): Promise<bigint | null> {
    if (
      requestedBranchId === undefined ||
      requestedBranchId === null ||
      tenantId === null
    ) {
      return null;
    }

    const branch = await this.db.branch.findFirst({
      where: { id: BigInt(requestedBranchId), tenantId },
      select: { id: true },
    });
    if (!branch) {
      throw new NotFoundException(`Branch ${requestedBranchId} not found`);
    }
    return branch.id;
  }

  private toListItem(staffUser: StaffUserRow) {
    return {
      id: staffUser.id.toString(),
      email: staffUser.email,
      phone: staffUser.phone,
      full_name: staffUser.fullName,
      tenant_id: staffUser.tenantId?.toString() ?? null,
      tenant_name: staffUser.tenant?.name ?? null,
      status_id: staffUser.statusId.toString(),
      status: staffUser.status.code,
      mfa_enabled: staffUser.mfaEnabled,
      created_at: staffUser.createdAt.toISOString(),
    };
  }

  private parseSort(sort?: string) {
    const [field, dir] = sort?.split(':') ?? [];
    const direction = dir?.toLowerCase() === 'asc' ? 'asc' : 'desc';

    switch (field?.toLowerCase()) {
      case 'id':
        return { id: direction } as const;
      case 'email':
        return { email: direction } as const;
      case 'full_name':
      case 'fullname':
        return { fullName: direction } as const;
      default:
        return { createdAt: direction } as const;
    }
  }
}
