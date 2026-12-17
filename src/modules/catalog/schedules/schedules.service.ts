import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CATALOG_MANAGE,
  CATALOG_READ,
  CatalogAccessService,
  formatDate,
  formatTime,
  idOrNull,
} from '../common/catalog-access.service.js';
import type {
  CreateScheduleDto,
  ScheduleListQuery,
} from '../dto/catalog.dto.js';

const SORT_FIELDS = {
  id: 'id',
  departure_time: 'departureTime',
  valid_from: 'validFrom',
  valid_to: 'validTo',
};

const SELECT = {
  id: true,
  tenantId: true,
  serviceLineId: true,
  resourceId: true,
  daysOfWeek: true,
  departureTime: true,
  validFrom: true,
  validTo: true,
} satisfies Prisma.ScheduleSelect;

type Row = Prisma.ScheduleGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class SchedulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: ScheduleListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CATALOG_READ,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.ScheduleWhereInput = {
      ...this.catalog.tenantFilter(tenantId),
      ...(query.service_line_id !== undefined && {
        serviceLineId: BigInt(query.service_line_id),
      }),
      ...(query.resource_id !== undefined && {
        resourceId: BigInt(query.resource_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.schedule.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.schedule.count({ where }),
    ]);
    return paginated(rows.map(toSchedule), total, page, limit);
  }

  /**
   * Creates a schedule, or with `dto.id` set replaces that schedule's fields.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateScheduleDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CATALOG_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;

    const validFrom = new Date(`${dto.valid_from}T00:00:00Z`);
    const validTo = new Date(`${dto.valid_to}T00:00:00Z`);
    if (validTo < validFrom) {
      throw new UnprocessableEntityException(
        'valid_to cannot be before valid_from',
      );
    }
    const days = [...new Set(dto.days_of_week)].sort((a, b) => a - b);
    const time =
      dto.departure_time.length === 5
        ? `${dto.departure_time}:00`
        : dto.departure_time;
    const departureTime = new Date(`1970-01-01T${time}Z`);

    const line = await this.db.serviceLine.findFirst({
      where: { id: BigInt(dto.service_line_id), tenantId },
      select: {
        id: true,
        productTypeId: true,
        status: { select: { code: true } },
      },
    });
    if (!line) {
      throw new BadRequestException(
        `Invalid service_line_id: ${dto.service_line_id}`,
      );
    }
    if (line.status.code === 'INACTIVE') {
      throw new UnprocessableEntityException('Service line is inactive');
    }

    const resourceId = dto.resource_id ? BigInt(dto.resource_id) : null;
    if (resourceId !== null) {
      const resource = await this.db.resource.findFirst({
        where: { id: resourceId, tenantId },
        select: { productTypeId: true, status: { select: { code: true } } },
      });
      if (!resource) {
        throw new BadRequestException(
          `Invalid resource_id: ${dto.resource_id}`,
        );
      }
      if (resource.productTypeId !== line.productTypeId) {
        throw new UnprocessableEntityException(
          'Resource and service line belong to different product types',
        );
      }
      if (resource.status.code !== 'ACTIVE') {
        throw new UnprocessableEntityException(
          `Resource is ${resource.status.code}; only an ACTIVE resource can be scheduled`,
        );
      }
    }

    const existingId = dto.id != null ? BigInt(dto.id) : null;

    const saved = await this.db.$transaction(async (tx) => {
      if (existingId !== null) {
        const current = await tx.schedule.findFirst({
          where: { id: existingId, tenantId },
          select: { id: true },
        });
        if (!current) {
          throw new NotFoundException(`Schedule ${dto.id} not found`);
        }
      }
      if (resourceId !== null) {
        // A vehicle cannot depart twice at the same time on overlapping days.
        await this.catalog.lock(tx, `schedule-resource:${resourceId}`);
        const clash = await tx.schedule.findFirst({
          where: {
            tenantId,
            resourceId,
            ...(existingId !== null && { id: { not: existingId } }),
            departureTime,
            daysOfWeek: { hasSome: days },
            AND: [
              { OR: [{ validFrom: null }, { validFrom: { lte: validTo } }] },
              { OR: [{ validTo: null }, { validTo: { gte: validFrom } }] },
            ],
          },
          select: { id: true },
        });
        if (clash) {
          throw new ConflictException(
            `Resource already has schedule ${clash.id} at ${time} on overlapping days and dates`,
          );
        }
      }
      const values = {
        serviceLineId: line.id,
        resourceId,
        daysOfWeek: days,
        departureTime,
        validFrom,
        validTo,
      };
      const row =
        existingId === null
          ? await tx.schedule.create({
              data: { tenantId, ...values },
              select: SELECT,
            })
          : await tx.schedule.update({
              where: { id: existingId },
              data: values,
              select: SELECT,
            });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: existingId === null ? 'CREATE' : 'UPDATE',
        entity: 'SERVICE_LINE',
        entityId: line.id,
        diff: { schedule: toSchedule(row) } as Prisma.InputJsonValue,
      });
      return row;
    });
    return toSchedule(saved);
  }
}

function toSchedule(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    service_line_id: Number(r.serviceLineId),
    resource_id: idOrNull(r.resourceId),
    days_of_week: r.daysOfWeek,
    departure_time: formatTime(r.departureTime),
    valid_from: formatDate(r.validFrom),
    valid_to: formatDate(r.validTo),
  };
}
