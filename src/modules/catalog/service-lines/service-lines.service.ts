import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CATALOG_MANAGE,
  CATALOG_READ,
  CatalogAccessService,
} from '../common/catalog-access.service.js';
import type {
  CreateServiceLineDto,
  ServiceLineListQuery,
} from '../dto/catalog.dto.js';
import { orderStops } from './service-line-validation.js';

const SORT_FIELDS = { id: 'id', code: 'code', name: 'name' };

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  code: true,
  name: true,
  status: { select: { code: true } },
} satisfies Prisma.ServiceLineSelect;

type Row = Prisma.ServiceLineGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class ServiceLinesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: ServiceLineListQuery,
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
    const where: Prisma.ServiceLineWhereInput = {
      ...this.catalog.tenantFilter(tenantId),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.status && { status: { code: query.status } }),
      ...(query.q && {
        OR: [
          { code: { contains: query.q, mode: 'insensitive' } },
          { name: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.serviceLine.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.serviceLine.count({ where }),
    ]);
    return paginated(rows.map(toServiceLine), total, page, limit);
  }

  /** Creates the line and its ordered stops together. */
  async create(
    user: AuthUser | undefined,
    dto: CreateServiceLineDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CATALOG_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;
    const line = dto.service_line;
    const productTypeId = BigInt(line.product_type_id);

    await this.catalog.assertProductType(productTypeId, tenantId);
    const stops = orderStops(dto.stops);
    const statusId = await this.lookups.idOf(
      'SERVICE_LINE_STATUS',
      line.status,
      'status',
    );

    const locationIds = [...new Set(stops.map((s) => BigInt(s.location_id)))];
    const found = await this.db.location.findMany({
      where: { id: { in: locationIds } },
      select: { id: true },
    });
    if (found.length !== locationIds.length) {
      const known = new Set(found.map((l) => l.id));
      const missing = locationIds.filter((id) => !known.has(id));
      throw new BadRequestException(
        `Invalid location_id: ${missing.join(', ')}`,
      );
    }

    const created = await this.db.$transaction(async (tx) => {
      await this.catalog.lock(tx, `service-line:${tenantId}:${line.code}`);
      const clash = await tx.serviceLine.findFirst({
        where: { tenantId, code: line.code },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(
          `Service line code ${line.code} already exists`,
        );
      }
      const row = await tx.serviceLine.create({
        data: {
          tenantId,
          productTypeId,
          code: line.code,
          name: line.name,
          statusId,
          serviceStops: {
            create: stops.map((s) => ({
              seq: s.seq,
              locationId: BigInt(s.location_id),
              offsetMinutes: s.offset_minutes,
              isPickupDrop: s.is_pickup_drop,
            })),
          },
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: 'CREATE',
        entity: 'SERVICE_LINE',
        entityId: row.id,
        diff: { after: toServiceLine(row), stops } as Prisma.InputJsonValue,
      });
      return row;
    });

    return {
      ...toServiceLine(created),
      stops: stops.map((s) => ({
        service_line_id: Number(created.id),
        seq: s.seq,
        location_id: s.location_id,
        offset_minutes: s.offset_minutes,
        is_pickup_drop: s.is_pickup_drop,
      })),
    };
  }
}

function toServiceLine(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    code: r.code,
    name: r.name,
    status: r.status.code,
  };
}
