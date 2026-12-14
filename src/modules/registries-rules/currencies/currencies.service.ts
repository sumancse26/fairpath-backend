import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { paginated, parseSort } from '../common/list.js';
import type { CurrencyListQuery } from '../dto/registry.dto.js';

const SORT_FIELDS = { id: 'id', code: 'code' };

@Injectable()
export class CurrenciesService {
  constructor(private readonly db: DatabaseService) {}

  async list(query: CurrencyListQuery) {
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'code',
      dir: 'asc',
    });
    const where: Prisma.CurrencyWhereInput = query.q
      ? { code: { contains: query.q.toUpperCase() } }
      : {};
    const [rows, total] = await Promise.all([
      this.db.currency.findMany({
        where,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.currency.count({ where }),
    ]);
    return paginated(
      rows.map((r) => ({ id: Number(r.id), code: r.code, symbol: r.symbol })),
      total,
      page,
      limit,
    );
  }
}
