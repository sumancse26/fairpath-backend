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
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CATALOG_MANAGE,
  CATALOG_READ,
  CatalogAccessService,
} from '../common/catalog-access.service.js';
import type {
  CreateResourceDto,
  ResourceListQuery,
} from '../dto/catalog.dto.js';

const SORT_FIELDS = {
  id: 'id',
  identifier: 'identifier',
  registration_no: 'registrationNo',
  version: 'version',
};

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  offeringId: true,
  identifier: true,
  registrationNo: true,
  attributes: true,
  version: true,
  status: { select: { code: true } },
} satisfies Prisma.ResourceSelect;

type Row = Prisma.ResourceGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class ResourcesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: ResourceListQuery,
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
    const where: Prisma.ResourceWhereInput = {
      ...this.catalog.tenantFilter(tenantId),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.offering_id !== undefined && {
        offeringId: BigInt(query.offering_id),
      }),
      ...(query.status && { status: { code: query.status } }),
      ...(query.q && {
        OR: [
          { identifier: { contains: query.q, mode: 'insensitive' } },
          { registrationNo: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.resource.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.resource.count({ where }),
    ]);
    return paginated(rows.map(toResource), total, page, limit);
  }

  /**
   * Registers a resource, or with `dto.id` set replaces that resource's
   * fields and bumps its version.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateResourceDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CATALOG_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;
    const productTypeId = BigInt(dto.product_type_id);

    await this.catalog.assertProductType(productTypeId, tenantId);
    await this.catalog.assertOffering(
      BigInt(dto.offering_id),
      tenantId,
      productTypeId,
    );
    const existingId = dto.id != null ? BigInt(dto.id) : null;
    if (existingId === null && dto.status === 'RETIRED') {
      throw new UnprocessableEntityException(
        'A new resource cannot be RETIRED',
      );
    }
    const statusId = await this.lookups.idOf(
      'RESOURCE_STATUS',
      dto.status,
      'status',
    );
    const registrationNo = dto.registration_no ?? '';

    const created = await this.db.$transaction(async (tx) => {
      await this.catalog.lock(tx, `resource:${tenantId}`);
      if (existingId !== null) {
        const current = await tx.resource.findFirst({
          where: { id: existingId, tenantId },
          select: { id: true },
        });
        if (!current) {
          throw new NotFoundException(`Resource ${dto.id} not found`);
        }
      }
      const clash = await tx.resource.findFirst({
        where: {
          tenantId,
          ...(existingId !== null && { id: { not: existingId } }),
          OR: [
            { identifier: { equals: dto.identifier, mode: 'insensitive' } },
            ...(registrationNo
              ? [
                  {
                    registrationNo: {
                      equals: registrationNo,
                      mode: 'insensitive' as const,
                    },
                  },
                ]
              : []),
          ],
        },
        select: { identifier: true },
      });
      if (clash) {
        throw new ConflictException(
          'A resource with this identifier or registration number already exists',
        );
      }
      const values = {
        productTypeId,
        offeringId: BigInt(dto.offering_id),
        identifier: dto.identifier,
        registrationNo,
        statusId,
        attributes: (dto.attributes ??
          Prisma.JsonNull) as Prisma.InputJsonValue,
      };
      const row =
        existingId === null
          ? await tx.resource.create({
              data: { tenantId, ...values },
              select: SELECT,
            })
          : await tx.resource.update({
              where: { id: existingId },
              data: { ...values, version: { increment: 1 } },
              select: SELECT,
            });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: existingId === null ? 'CREATE' : 'UPDATE',
        entity: 'RESOURCE',
        entityId: row.id,
        diff: { after: toResource(row) } as Prisma.InputJsonValue,
      });
      return row;
    });
    return toResource(created);
  }
}

function toResource(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    offering_id: Number(r.offeringId),
    identifier: r.identifier,
    registration_no: r.registrationNo || null,
    status: r.status.code,
    attributes: r.attributes ?? {},
    version: r.version,
  };
}
