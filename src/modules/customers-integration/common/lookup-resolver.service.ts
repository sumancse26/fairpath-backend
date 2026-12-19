import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';

/**
 * Translates between the lookup codes the API speaks ("ACTIVE") and the
 * `lookup_dtl.id` values the database stores. Only global values
 * (no product type) are used.
 */
@Injectable()
export class LookupResolver {
  constructor(private readonly db: DatabaseService) {}

  /** Id of `code` in `group`; a 400 naming the field when it does not exist. */
  async idOf(group: string, code: string, field: string): Promise<bigint> {
    const [id] = await this.idsOf(group, [code], field);
    return id!;
  }

  /** Confirms `id` is an active global value of `group`; a 400 naming the field otherwise. */
  async assertId(group: string, id: bigint, field: string): Promise<bigint> {
    const row = await this.db.lookupDtl.findFirst({
      where: {
        id,
        isActive: true,
        productTypeId: null,
        lookupMst: { code: group },
      },
      select: { id: true },
    });
    if (!row) {
      throw new BadRequestException(`Invalid ${field}: ${id}`);
    }
    return row.id;
  }

  /** Ids for each code, in input order (duplicates removed). */
  async idsOf(group: string, codes: string[], field: string): Promise<bigint[]> {
    const unique = [...new Set(codes)];
    if (unique.length === 0) {
      return [];
    }

    const rows = await this.db.lookupDtl.findMany({
      where: {
        code: { in: unique },
        isActive: true,
        productTypeId: null,
        lookupMst: { code: group },
      },
      select: { id: true, code: true },
    });
    const byCode = new Map(rows.map((r) => [r.code, r.id]));

    const unknown = unique.filter((c) => !byCode.has(c));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Invalid ${field}: ${unknown.join(', ')}`,
      );
    }
    return unique.map((c) => byCode.get(c)!);
  }

  /** `lookup_dtl.id` -> code, for turning stored ids back into API values. */
  async codesOf(ids: bigint[]): Promise<Map<bigint, string>> {
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.db.lookupDtl.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, code: true },
    });
    return new Map(rows.map((r) => [r.id, r.code]));
  }
}
