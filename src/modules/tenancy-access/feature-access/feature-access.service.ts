import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type {
  AccessUserQuerySchema,
  SetFeaturesSchema,
} from '../dto/feature-access.dto.js';
import {
  applyOverrides,
  availableFeatureWhere,
  grantedFeatureWhere,
  hasPermission,
} from './effective-access.js';

const MANAGE_PERMISSION = 'role.manage';
const PLATFORM_SUPER_ADMIN_ROLE_ID = 1n;
const TENANT_ADMIN_ROLE_NAME = 'tenant admin';

interface RoleRef {
  id: bigint;
  tenantId: bigint | null;
  name: string;
  isSystem: boolean;
}

/**
 * Who may open which feature. Grants are additive: a user gets their role's
 * features plus the ones granted to them directly. A super admin may change
 * any role or user; anyone else needs `role.manage`, stays inside their own
 * tenant and can only give or take away features they hold themselves.
 */
@Injectable()
export class FeatureAccessService {
  constructor(private readonly db: DatabaseService) {}

  /** Every feature in use, flagged with whether the caller may grant it. */
  async listFeatures(user: AuthUser) {
    await this.assertCanManage(user);
    const [features, held] = await Promise.all([
      this.db.features.findMany({
        where: availableFeatureWhere(user.isSuperAdmin ? null : user.tenantId),
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          parent: true,
          featureName: true,
          permissionCode: true,
        },
      }),
      this.heldFeatureIds(user),
    ]);
    return features.map((f) => ({
      id: f.id.toString(),
      parent_id: f.parent?.toString() ?? null,
      name: f.featureName,
      permission: f.permissionCode,
      grantable: held === null || held.has(f.id),
    }));
  }

  async listRoles(user: AuthUser) {
    await this.assertCanManage(user);
    const roles = await this.db.role.findMany({
      where: this.visibleRoleWhere(user),
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      select: {
        id: true,
        tenantId: true,
        name: true,
        isSystem: true,
        tenant: { select: { name: true } },
        roleFeatures: { select: { featureId: true } },
        tenantOverrides: {
          // Super admins see and edit the shared role itself.
          where: { tenantId: this.overrideTenant(user) },
          select: { featureId: true, isGranted: true },
        },
      },
    });
    return roles.map((role) => {
      const reason = this.lockReason(user, role);
      return {
        id: role.id.toString(),
        name: role.name,
        tenant_name: role.tenant?.name ?? null,
        is_system: role.isSystem,
        editable: reason === null,
        locked_reason: reason,
        company_only: !user.isSuperAdmin && this.isShared(role),
        feature_ids: applyOverrides(
          role.roleFeatures.map((g) => g.featureId),
          role.tenantOverrides,
        ).map(String),
      };
    });
  }

  async setRoleFeatures(
    id: number,
    payload: SetFeaturesSchema,
    user: AuthUser,
  ) {
    await this.assertCanManage(user);
    const role = await this.db.role.findFirst({
      where: { AND: [{ id: BigInt(id) }, this.visibleRoleWhere(user)] },
      select: {
        id: true,
        tenantId: true,
        name: true,
        isSystem: true,
        roleFeatures: { select: { featureId: true } },
        tenantOverrides: {
          where: { tenantId: this.overrideTenant(user) },
          select: { featureId: true, isGranted: true },
        },
      },
    });
    if (!role) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    const reason = this.lockReason(user, role);
    if (reason) {
      throw new ForbiddenException(reason);
    }

    const shared = role.roleFeatures.map((g) => g.featureId);
    const requested = payload.feature_ids.map(BigInt);
    const { added, removed } = await this.diff(
      user,
      applyOverrides(shared, role.tenantOverrides),
      requested,
    );

    // A shared role belongs to every company, so anyone but a super admin
    // only records how their own company differs from it.
    if (!user.isSuperAdmin && this.isShared(role)) {
      await this.saveOverrides(user, role.id, shared, requested);
    } else {
      const revoked = await this.lostPermissions(removed, payload.feature_ids);
      await this.db.$transaction([
        this.db.rolePermission.deleteMany({
          where: { roleId: role.id, permission: { code: { in: revoked } } },
        }),
        this.db.roleFeatures.deleteMany({
          where: { roleId: role.id, featureId: { in: removed } },
        }),
        this.db.roleFeatures.createMany({
          data: added.map((featureId) => ({ roleId: role.id, featureId })),
          skipDuplicates: true,
        }),
      ]);
    }
    return { feature_ids: payload.feature_ids.map(String) };
  }

  /** Replaces the company's differences from the shared role. */
  private async saveOverrides(
    user: AuthUser,
    roleId: bigint,
    shared: bigint[],
    requested: bigint[],
  ): Promise<void> {
    const tenantId = BigInt(user.tenantId!);
    const before = new Set(shared);
    const after = new Set(requested);
    const rows = [
      ...requested
        .filter((id) => !before.has(id))
        .map((featureId) => ({ featureId, isGranted: true })),
      ...shared
        .filter((id) => !after.has(id))
        .map((featureId) => ({ featureId, isGranted: false })),
    ];
    await this.db.$transaction([
      this.db.tenantRoleFeatures.deleteMany({ where: { tenantId, roleId } }),
      this.db.tenantRoleFeatures.createMany({
        data: rows.map((row) => ({
          ...row,
          tenantId,
          roleId,
          createdById: BigInt(user.id),
        })),
      }),
    ]);
  }

  /**
   * Permission codes a role must lose with the screens it loses: without this
   * the menu item would disappear while the API kept accepting the calls. A
   * code still carried by one of the role's remaining screens stays.
   */
  private async lostPermissions(
    removed: bigint[],
    remaining: number[],
  ): Promise<string[]> {
    if (!removed.length) return [];
    const codesOf = async (ids: bigint[]) => {
      const rows = await this.db.features.findMany({
        where: { id: { in: ids }, permissionCode: { not: null } },
        select: { permissionCode: true },
      });
      return new Set(rows.map((r) => r.permissionCode!));
    };
    const [lost, kept] = await Promise.all([
      codesOf(removed),
      codesOf(remaining.map(BigInt)),
    ]);
    return [...lost].filter((code) => !kept.has(code));
  }

  /** Staff the caller may grant to, filtered by name or email. */
  async listUsers(query: AccessUserQuerySchema, user: AuthUser) {
    await this.assertCanManage(user);
    const where: Prisma.StaffUserWhereInput = this.visibleUserWhere(user);
    if (query.search) {
      where.OR = [
        { fullName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    const users = await this.db.staffUser.findMany({
      where,
      take: query.limit,
      orderBy: { fullName: 'asc' },
      select: {
        id: true,
        fullName: true,
        email: true,
        tenant: { select: { name: true } },
      },
    });
    return users.map((u) => ({
      id: u.id.toString(),
      full_name: u.fullName,
      email: u.email,
      tenant_name: u.tenant?.name ?? null,
    }));
  }

  async getUserFeatures(id: number, user: AuthUser) {
    await this.assertCanManage(user);
    const target = await this.findUser(BigInt(id), user);
    const membership = target.memberships[0];
    // The role as the target's company sees it, not the caller's.
    const roleFeatureIds = membership
      ? applyOverrides(
          membership.role.roleFeatures.map((g) => g.featureId),
          membership.role.tenantOverrides.filter(
            (o) => o.tenantId === membership.tenantId,
          ),
        )
      : [];
    return {
      id: target.id.toString(),
      full_name: target.fullName,
      role_name: membership?.role.name ?? null,
      role_feature_ids: roleFeatureIds.map(String),
      feature_ids: target.userFeatures.map((g) => g.featureId.toString()),
    };
  }

  async setUserFeatures(
    id: number,
    payload: SetFeaturesSchema,
    user: AuthUser,
  ) {
    await this.assertCanManage(user);
    const target = await this.findUser(BigInt(id), user);
    const { added, removed } = await this.diff(
      user,
      target.userFeatures.map((g) => g.featureId),
      payload.feature_ids.map(BigInt),
    );
    await this.db.$transaction([
      this.db.userFeatures.deleteMany({
        where: { staffUserId: target.id, featureId: { in: removed } },
      }),
      this.db.userFeatures.createMany({
        data: added.map((featureId) => ({
          staffUserId: target.id,
          featureId,
          createdById: BigInt(user.id),
        })),
        skipDuplicates: true,
      }),
    ]);
    return { feature_ids: payload.feature_ids.map(String) };
  }

  private async assertCanManage(user: AuthUser): Promise<void> {
    if (user.isSuperAdmin) return;
    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to a tenant');
    }
    const allowed = await hasPermission(
      this.db,
      { userId: user.id, roleId: user.roleId, tenantId: user.tenantId },
      MANAGE_PERMISSION,
    );
    if (!allowed) {
      throw new ForbiddenException(`Missing permission: ${MANAGE_PERMISSION}`);
    }
  }

  /** Ids of the features the caller holds; `null` means all of them. */
  private async heldFeatureIds(user: AuthUser): Promise<Set<bigint> | null> {
    if (user.isSuperAdmin) return null;
    const rows = await this.db.features.findMany({
      where: {
        AND: [
          availableFeatureWhere(user.tenantId),
          grantedFeatureWhere({
            userId: user.id,
            roleId: user.roleId,
            tenantId: user.tenantId,
          }),
        ],
      },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  /**
   * What a full replacement adds and removes. Only the changes are checked, so
   * grants the caller cannot touch survive as long as they are sent back.
   */
  private async diff(user: AuthUser, current: bigint[], requested: bigint[]) {
    const before = new Set(current);
    const after = new Set(requested);
    const added = requested.filter((id) => !before.has(id));
    const removed = current.filter((id) => !after.has(id));

    if (added.length) {
      const found = await this.db.features.count({
        where: { id: { in: added }, status: 1 },
      });
      if (found !== added.length) {
        throw new NotFoundException('One or more features were not found');
      }
    }
    const held = await this.heldFeatureIds(user);
    if (held && [...added, ...removed].some((id) => !held.has(id))) {
      throw new ForbiddenException(
        'You can only give or remove features you have yourself',
      );
    }
    return { added, removed };
  }

  /** System roles and the caller's own tenant roles; super admins see all. */
  private visibleRoleWhere(user: AuthUser): Prisma.RoleWhereInput {
    if (user.isSuperAdmin) return {};
    return {
      id: { not: PLATFORM_SUPER_ADMIN_ROLE_ID },
      OR: [{ tenantId: BigInt(user.tenantId!) }, { tenantId: null }],
    };
  }

  private isShared(role: RoleRef): boolean {
    return role.isSystem || role.tenantId === null;
  }

  /** Whose changes to shared roles apply to this caller; none for super admins. */
  private overrideTenant(user: AuthUser): bigint {
    // -1 matches no company.
    return user.isSuperAdmin ? -1n : BigInt(user.tenantId!);
  }

  /**
   * Why the caller may not change this role, or `null` if they may. Removing a
   * screen from your own role cannot be undone by you, and Tenant Admin is the
   * role that manages access, so both are left to a super admin.
   */
  private lockReason(user: AuthUser, role: RoleRef): string | null {
    if (role.id === PLATFORM_SUPER_ADMIN_ROLE_ID) {
      return 'The platform super admin role always has every feature';
    }
    if (user.isSuperAdmin) return null;
    if (
      this.isShared(role) &&
      role.name.trim().toLowerCase() === TENANT_ADMIN_ROLE_NAME
    ) {
      return 'Only a platform super admin can change the Tenant Admin role';
    }
    if (user.roleId !== null && role.id === BigInt(user.roleId)) {
      return 'You cannot change your own role';
    }
    return null;
  }

  private visibleUserWhere(user: AuthUser): Prisma.StaffUserWhereInput {
    return user.isSuperAdmin ? {} : { tenantId: BigInt(user.tenantId!) };
  }

  private async findUser(id: bigint, user: AuthUser) {
    const target = await this.db.staffUser.findFirst({
      where: { id, ...this.visibleUserWhere(user) },
      select: {
        id: true,
        fullName: true,
        userFeatures: { select: { featureId: true } },
        // Same "primary" membership that sign-in uses.
        memberships: {
          where: { status: { code: 'ACTIVE' } },
          orderBy: { id: 'asc' },
          take: 1,
          select: {
            tenantId: true,
            role: {
              select: {
                name: true,
                roleFeatures: { select: { featureId: true } },
                tenantOverrides: {
                  select: {
                    tenantId: true,
                    featureId: true,
                    isGranted: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!target) {
      throw new NotFoundException(`Staff user ${id} not found`);
    }
    return target;
  }
}
