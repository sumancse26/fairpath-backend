import { Injectable } from '@nestjs/common';
import type { LookupQueryType } from './dto/lookup.dto.js';
import { DatabaseService } from '../../database/database.service.js';

export type LookupValue = {
  id: number;
  code: string;
  label: string;
  sort_order: number;
  product_type_id: number | null;
  metadata: unknown;
};

@Injectable()
export class LookupsService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Returns the active values of each requested lookup group
   * (`lookup_mst.id`), keyed by that id. Every requested id is present in
   * the result; unknown or empty groups map to an empty array.
   */
  async getValues(query: LookupQueryType) {
    const rows = await this.db.lookupDtl.findMany({
      where: {
        lookupMstId: { in: query.ids.map((id) => BigInt(id)) },
        isActive: true,
      },
      orderBy: [{ lookupMstId: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        lookupMstId: true,
        productTypeId: true,
        code: true,
        label: true,
        sortOrder: true,
        metadata: true,
      },
    });

    const result: Record<string, LookupValue[]> = Object.fromEntries(
      query.ids.map((id) => [String(id), []]),
    );

    for (const r of rows) {
      result[r.lookupMstId.toString()].push({
        id: Number(r.id),
        code: r.code,
        label: r.label,
        sort_order: r.sortOrder,
        product_type_id:
          r.productTypeId === null ? null : Number(r.productTypeId),
        metadata: r.metadata ?? null,
      });
    }

    return result;
  }
}
