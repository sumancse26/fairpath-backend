import { Injectable } from '@nestjs/common';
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
import { codeBase, uniqueCode } from '../common/generate-code.js';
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
  selectionModeId: true,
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

  /** The caller's tenant offerings only; a super admin with no tenant sees all. */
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
      ...(tenantId !== undefined && { tenantId }),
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
   * preset unless the `tenant_id` cookie selects a tenant.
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

    // An offering only needs an existing, active product type; tenants are not
    // required to have it pre-enabled (no API manages tenant_product_type).
    await this.catalog.assertProductType(productTypeId, tenantId, {
      requireTenantEnabled: false,
    });
    const selectionModeId = await this.lookups.assertId(
      'SELECTION_MODE',
      BigInt(dto.selection_mode_id),
      'selection_mode_id',
    );
    const features = [...new Set(dto.features)];
    await this.lookups.idsOf('OFFERING_FEATURE', features, 'features');

    const created = await this.db.$transaction(async (tx) => {
      await this.catalog.lock(tx, `offering:${tenantId ?? 'platform'}`);
      const code = await this.generateCode(tx, tenantId, dto.name);
      const row = await tx.offering.create({
        data: {
          tenantId,
          productTypeId,
          code,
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

  /** Slug of the name (e.g. "AC Sleeper" -> AC-SLEEPER), suffixed -2, -3... on clash. */
  private async generateCode(
    tx: Prisma.TransactionClient,
    tenantId: bigint | null,
    name: string,
  ): Promise<string> {
    const base = codeBase(name, 'OFFERING');
    const taken = new Set(
      (
        await tx.offering.findMany({
          where: { tenantId, code: { startsWith: base } },
          select: { code: true },
        })
      ).map((r) => r.code),
    );
    return uniqueCode(base, taken);
  }
}

function toOffering(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: idOrNull(r.tenantId),
    product_type_id: Number(r.productTypeId),
    code: r.code,
    name: r.name,
    selection_mode_id: Number(r.selectionModeId),
    selection_mode: r.selectionMode.code,
    features: r.offeringFeatures.map((f) => f.featureCode),
    is_active: r.isActive,
    version: r.version,
  };
}
