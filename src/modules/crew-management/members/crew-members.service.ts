import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CREW_MANAGE,
  CREW_READ,
  CrewAccessService,
  dateOut,
  toDate,
} from '../common/crew-access.service.js';
import type { CreateCrewDto, CrewListQuery } from '../dto/crew.dto.js';

const SELECT = {
  id: true,
  tenantId: true,
  staffUserId: true,
  branchId: true,
  firstName: true,
  lastName: true,
  phone: true,
  emergencyContact: true,
  employmentTypeId: true,
  statusId: true,
  hireDate: true,
  address: true,
  attributes: true,
  crewMemberRoles: {
    select: { crewRoleId: true, isPrimary: true, notes: true },
    orderBy: { crewRoleId: 'asc' },
  },
} satisfies Prisma.CrewMemberSelect;

type Row = Prisma.CrewMemberGetPayload<{ select: typeof SELECT }>;

const SORT_FIELDS = {
  id: 'id',
  first_name: 'firstName',
  last_name: 'lastName',
  hire_date: 'hireDate',
};

export function toCrew(row: Row) {
  return {
    id: Number(row.id),
    tenant_id: Number(row.tenantId),
    staff_user_id: row.staffUserId === null ? null : Number(row.staffUserId),
    branch_id: row.branchId === null ? null : Number(row.branchId),
    first_name: row.firstName,
    last_name: row.lastName,
    phone: row.phone,
    emergency_contact: row.emergencyContact,
    employment_type_id: Number(row.employmentTypeId),
    status_id: Number(row.statusId),
    hire_date: dateOut(row.hireDate),
    address: row.address,
    attributes: row.attributes ?? {},
    roles: row.crewMemberRoles.map((r) => ({
      crew_role_id: Number(r.crewRoleId),
      is_primary: r.isPrimary,
      notes: r.notes,
    })),
  };
}

@Injectable()
export class CrewMembersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly lookups: LookupResolver,
    private readonly crew: CrewAccessService,
  ) {}

  /** A tenant's crew; a super admin sees all, or one tenant via the tenant cookie. */
  async list(
    user: AuthUser | undefined,
    query: CrewListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CREW_READ,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.CrewMemberWhereInput = {
      ...(tenantId !== undefined && { tenantId }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
      ...(query.employment_type_id !== undefined && {
        employmentTypeId: BigInt(query.employment_type_id),
      }),
      ...(query.branch_id !== undefined && {
        branchId: BigInt(query.branch_id),
      }),
      ...(query.role_id !== undefined && {
        crewMemberRoles: { some: { crewRoleId: BigInt(query.role_id) } },
      }),
      ...(query.q && {
        OR: [
          { firstName: { contains: query.q, mode: 'insensitive' } },
          { lastName: { contains: query.q, mode: 'insensitive' } },
          { phone: { contains: query.q } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.crewMember.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.crewMember.count({ where }),
    ]);
    return paginated(rows.map(toCrew), total, page, limit);
  }

  /**
   * Registers a crew member and the roles they can fill. The phone must not
   * belong to another active crew member of the tenant, and a staff login can
   * be linked to one person only.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateCrewDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CREW_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);

    const [employmentTypeId, statusId] = await Promise.all([
      this.lookups.assertId(
        'EMPLOYMENT_TYPE',
        BigInt(dto.employment_type_id),
        'employment_type_id',
      ),
      this.lookups.assertId('CREW_STATUS', BigInt(dto.status_id), 'status_id'),
    ]);
    const statusCode = (await this.lookups.codesOf([statusId])).get(statusId);
    if (statusCode === 'TERMINATED') {
      throw new BadRequestException(
        'status_id cannot be a terminated status for a new crew member',
      );
    }
    const roleIds = dto.roles.map((r) => BigInt(r.crew_role_id));
    await this.crew.assertCrewRoles(tenantId, roleIds, 'roles[].crew_role_id');

    const [staff, branch] = await Promise.all([
      dto.staff_user_id === undefined
        ? null
        : this.db.staffUser.findFirst({
            where: { id: BigInt(dto.staff_user_id), tenantId },
            select: { id: true },
          }),
      dto.branch_id === undefined
        ? null
        : this.db.branch.findFirst({
            where: { id: BigInt(dto.branch_id), tenantId },
            select: { id: true },
          }),
    ]);
    if (dto.staff_user_id !== undefined && !staff) {
      throw new BadRequestException(
        `Invalid staff_user_id: ${dto.staff_user_id}`,
      );
    }
    if (dto.branch_id !== undefined && !branch) {
      throw new BadRequestException(`Invalid branch_id: ${dto.branch_id}`);
    }

    const roles =
      dto.roles.length > 0 && !dto.roles.some((r) => r.is_primary)
        ? dto.roles.map((r, i) => ({ ...r, is_primary: i === 0 }))
        : dto.roles;

    const row = await this.db.$transaction(async (tx) => {
      await this.crew.lock(tx, `crew-phone:${tenantId}:${dto.phone}`);
      const clash = await tx.crewMember.findFirst({
        where: {
          tenantId,
          phone: dto.phone,
          status: { code: { not: 'TERMINATED' } },
        },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(
          `Crew member ${clash.id} already uses this phone number`,
        );
      }
      if (staff) {
        const linked = await tx.crewMember.findFirst({
          where: { staffUserId: staff.id },
          select: { id: true },
        });
        if (linked) {
          throw new ConflictException(
            `Staff user ${staff.id} is already linked to crew member ${linked.id}`,
          );
        }
      }
      const created = await tx.crewMember.create({
        data: {
          tenantId,
          staffUserId: staff?.id ?? null,
          branchId: branch?.id ?? null,
          firstName: dto.first_name,
          lastName: dto.last_name,
          phone: dto.phone,
          emergencyContact: dto.emergency_contact ?? '',
          employmentTypeId,
          statusId,
          hireDate: dto.hire_date ? toDate(dto.hire_date) : null,
          address: dto.address ?? null,
          attributes: dto.attributes as Prisma.InputJsonValue,
          crewMemberRoles: {
            create: roles.map((r) => ({
              crewRoleId: BigInt(r.crew_role_id),
              isPrimary: r.is_primary,
              notes: r.notes ?? null,
            })),
          },
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'CREATE',
        entity: 'CREW_MEMBER',
        entityId: created.id,
        diff: { after: toCrew(created) } as Prisma.InputJsonValue,
      });
      return created;
    });
    return toCrew(row);
  }
}
