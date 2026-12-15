import { ConflictException, Injectable } from '@nestjs/common';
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
  idOrNull,
} from '../common/catalog-access.service.js';
import type {
  CreateOfferingDto,
  OfferingListQuery,
} from '../dto/catalog.dto.js';

const SORT_FIELDS = {
  id: 'id',
  code: 'code',
  name: 'name',
  version: 'version',
};

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  code: true,
  name: true,
  isActive: true,
  version: true,
  selectionMode: { select: { code: true } },
  offeringFeatures: {
    select: { featureCode: true },
    orderBy: { featureCode: 'asc' },
  },
} satisfies Prisma.OfferingSelect;

type Row = Prisma.OfferingGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class OfferingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  /** The caller's tenant offerings plus platform presets (tenant_id null). */
  async list(
    user: AuthUser | undefined,
    query: OfferingListQuery,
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
    const where: Prisma.OfferingWhereInput = {
      ...(tenantId !== undefined && { OR: [{ tenantId }, { tenantId: null }] }),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.selection_mode && {
        selectionMode: { code: query.selection_mode },
      }),
      ...(query.is_active !== undefined && { isActive: query.is_active }),
      ...(query.q && {
        AND: [
          {
            OR: [
              { code: { contains: query.q, mode: 'insensitive' } },
              { name: { contains: query.q, mode: 'insensitive' } },
            ],
          },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.offering.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.offering.count({ where }),
    ]);
    return paginated(rows.map(toOffering), total, page, limit);
  }

  /**
   * Tenant staff create tenant offerings. A super admin creates a platform
   * preset unless `X-Tenant-ID` selects a tenant.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateOfferingDto,
    tenantHeader?: string,
  ) {
    const tenantId =
      (await this.tenantAccess.resolve(
        user,
        CATALOG_MANAGE,
        tenantHeader,
        false,
      )) ?? null;
    const actorId = this.access.requireUser(user).id;
    const productTypeId = BigInt(dto.product_type_id);

    await this.catalog.assertProductType(productTypeId, tenantId);
    const selectionModeId = await this.lookups.idOf(
      'SELECTION_MODE',
      dto.selection_mode,
      'selection_mode',
    );
    const features = [...new Set(dto.features)];
    await this.lookups.idsOf('OFFERING_FEATURE', features, 'features');

    const created = await this.db.$transaction(async (tx) => {
      await this.catalog.lock(
        tx,
        `offering:${tenantId ?? 'platform'}:${dto.code}`,
      );
      const clash = await tx.offering.findFirst({
        where: { tenantId, code: dto.code },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(`Offering code ${dto.code} already exists`);
      }
      const row = await tx.offering.create({
        data: {
          tenantId,
          productTypeId,
          code: dto.code,
          name: dto.name,
          selectionModeId,
          isActive: dto.is_active,
          offeringFeatures: {
            create: features.map((featureCode) => ({ featureCode })),
          },
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: 'CREATE',
        entity: 'OFFERING',
        entityId: row.id,
        diff: { after: toOffering(row) } as Prisma.InputJsonValue,
      });
      return row;
    });
    return toOffering(created);
  }
}

function toOffering(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: idOrNull(r.tenantId),
    product_type_id: Number(r.productTypeId),
    code: r.code,
    name: r.name,
    selection_mode: r.selectionMode.code,
    features: r.offeringFeatures.map((f) => f.featureCode),
    is_active: r.isActive,
    version: r.version,
  };
}
