import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type {
  CreateStaffUserSchema,
  StaffUserListQuerySchema,
} from '../dto/staff-user.dto.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';

const ACTIVE_MEMBERSHIP_STATUS_ID = 20n;
const PLATFORM_SUPER_ADMIN_ROLE_ID = 1n;
const PLATFORM_SUPER_ADMIN_ROLE_NAME = 'platform super admin';
const TENANT_ADMIN_ROLE_NAME = 'tenant admin';
const ACTIVE_STATUS_CODE = 'ACTIVE';
const STAFF_STATUS_LOOKUP_CODE = 'STAFF_STATUS';
const PASSWORD_SALT_ROUNDS = 10;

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
  constructor(private readonly db: DatabaseService) {}

  async getStaffUsers(query: StaffUserListQuerySchema, user: AuthUser) {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    const tenantId = this.resolveListTenantId(query.tenant_id, user);
    const status = query.status?.trim();
    const { page, limit } = query;

    const where: {
      tenantId?: bigint;
      statusId?: bigint;
      status?: { code: string };
    } = {};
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
      meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
    };
  }

  async createStaffUser(payload: CreateStaffUserSchema, creatorId: string) {
    if (!creatorId) {
      throw new UnauthorizedException('Authentication required');
    }

    const tenantId = BigInt(payload.tenant_id);
    const { isPlatformSuperAdmin } = await this.assertCanManageTenantStaff(
      BigInt(creatorId),
      tenantId,
    );

    await this.assertTenantExists(tenantId, payload.tenant_id);

    const email = payload.email.trim().toLowerCase();
    await this.assertEmailAvailable(email);

    const statusId = await this.resolveStaffStatusId(payload.status);
    const roleId = await this.resolveAssignableRoleId(
      payload.role_id,
      tenantId,
      isPlatformSuperAdmin,
    );
    const branchId = await this.resolveBranchId(payload.branch_id, tenantId);

    const passwordHash = await bcrypt.hash(
      payload.password,
      PASSWORD_SALT_ROUNDS,
    );

    const { staffUser, membership } = await this.db.$transaction(async (tx) => {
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
   * The creator must be an active platform super admin, or an active tenant
   * admin of the target tenant.
   */
  private async assertCanManageTenantStaff(
    creatorId: bigint,
    tenantId: bigint,
  ): Promise<{ isPlatformSuperAdmin: boolean }> {
    const creator = await this.db.staffUser.findUnique({
      where: { id: creatorId },
      include: {
        memberships: {
          include: {
            role: { select: { name: true, isSystem: true, tenantId: true } },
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
    const isTenantAdmin = activeMemberships.some(
      (membership) =>
        membership.tenantId === tenantId &&
        membership.role.name.toLowerCase() === TENANT_ADMIN_ROLE_NAME,
    );

    if (!isPlatformSuperAdmin && !isTenantAdmin) {
      throw new ForbiddenException(
        'Only a tenant admin can create staff for that tenant',
      );
    }
    return { isPlatformSuperAdmin };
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
    tenantId: bigint,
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

  private async resolveBranchId(
    requestedBranchId: number | null | undefined,
    tenantId: bigint,
  ): Promise<bigint | null> {
    if (requestedBranchId === undefined || requestedBranchId === null) {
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
