import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { paginated, parseSort } from '../common/list.js';
import type { ProductTypeListQuery } from '../dto/registry.dto.js';

const SORT_FIELDS = { id: 'id', code: 'code', name: 'name' };

const SELECT = {
  id: true,
  code: true,
  name: true,
  defaultWorkflowId: true,
  config: true,
  isActive: true,
  inventoryModel: { select: { code: true } },
} satisfies Prisma.ProductTypeSelect;

type Row = Prisma.ProductTypeGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class ProductTypesService {
  constructor(private readonly db: DatabaseService) {}

  async list(query: ProductTypeListQuery) {
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.ProductTypeWhereInput = {
      ...(query.is_active !== undefined && { isActive: query.is_active }),
      ...(query.inventory_model && {
        inventoryModel: { code: query.inventory_model },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.productType.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.productType.count({ where }),
    ]);
    return paginated(rows.map(toProductType), total, page, limit);
  }
}

function toProductType(r: Row) {
  return {
    id: Number(r.id),
    code: r.code,
    name: r.name,
    inventory_model: r.inventoryModel.code,
    default_workflow_id:
      r.defaultWorkflowId === null ? null : Number(r.defaultWorkflowId),
    config: r.config,
    is_active: r.isActive,
  };
}
