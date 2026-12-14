import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { paginated, parseSort } from '../common/list.js';
import type { ExchangeRateListQuery } from '../dto/registry.dto.js';

const SORT_FIELDS = { id: 'id', effective_at: 'effectiveAt', rate: 'rate' };

const SELECT = {
  id: true,
  rate: true,
  effectiveAt: true,
  fromCurrency: { select: { code: true } },
  toCurrency: { select: { code: true } },
} satisfies Prisma.ExchangeRateSelect;

type Row = Prisma.ExchangeRateGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class ExchangeRatesService {
  constructor(private readonly db: DatabaseService) {}

  async list(query: ExchangeRateListQuery) {
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'effectiveAt',
      dir: 'desc',
    });
    const base: Prisma.ExchangeRateWhereInput = {
      ...(query.from_code && { fromCurrency: { code: query.from_code } }),
      ...(query.to_code && { toCurrency: { code: query.to_code } }),
    };

    let where = base;
    if (query.current_only) {
      // Newest rate per (from,to) pair among those already in effect.
      const now = new Date();
      const candidates = await this.db.exchangeRate.findMany({
        where: {
          ...base,
          OR: [{ effectiveAt: null }, { effectiveAt: { lte: now } }],
        },
        select: {
          id: true,
          fromCurrencyId: true,
          toCurrencyId: true,
          effectiveAt: true,
        },
      });
      const latest = new Map<string, (typeof candidates)[number]>();
      for (const c of candidates) {
        const key = `${c.fromCurrencyId}:${c.toCurrencyId}`;
        const cur = latest.get(key);
        const t = c.effectiveAt?.getTime() ?? 0;
        const ct = cur?.effectiveAt?.getTime() ?? 0;
        if (!cur || t > ct || (t === ct && c.id > cur.id)) {
          latest.set(key, c);
        }
      }
      where = { id: { in: [...latest.values()].map((c) => c.id) } };
    }

    const [rows, total] = await Promise.all([
      this.db.exchangeRate.findMany({
        where,
        select: SELECT,
        orderBy: [
          field === 'effectiveAt'
            ? { effectiveAt: { sort: dir, nulls: 'last' as const } }
            : { [field]: dir },
          { id: 'desc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.exchangeRate.count({ where }),
    ]);
    return paginated(rows.map(toRate), total, page, limit);
  }
}

function toRate(r: Row) {
  return {
    id: Number(r.id),
    from_code: r.fromCurrency.code,
    to_code: r.toCurrency.code,
    rate: Number(r.rate),
    effective_at: r.effectiveAt ? r.effectiveAt.toISOString() : null,
  };
}
