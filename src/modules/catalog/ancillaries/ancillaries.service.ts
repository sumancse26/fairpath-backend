import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import {
  CATALOG_READ,
  CatalogAccessService,
} from '../common/catalog-access.service.js';
import type { AncillaryListQuery } from '../dto/catalog.dto.js';

const SORT_FIELDS = { id: 'id', code: 'code', name: 'name' };

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  code: true,
  name: true,
  isActive: true,
  category: { select: { code: true } },
} satisfies Prisma.AncillaryProductSelect;

type Row = Prisma.AncillaryProductGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class AncillariesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: AncillaryListQuery,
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
    const where: Prisma.AncillaryProductWhereInput = {
      ...this.catalog.tenantFilter(tenantId),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.category && { category: { code: query.category } }),
      ...(query.is_active !== undefined && { isActive: query.is_active }),
      ...(query.q && {
        OR: [
          { code: { contains: query.q, mode: 'insensitive' } },
          { name: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.ancillaryProduct.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.ancillaryProduct.count({ where }),
    ]);
    return paginated(rows.map(toAncillary), total, page, limit);
  }
}

function toAncillary(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    code: r.code,
    name: r.name,
    category: r.category.code,
    is_active: r.isActive,
  };
}
