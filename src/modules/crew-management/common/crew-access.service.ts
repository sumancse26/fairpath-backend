import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { deriveKey } from './field-crypto.js';

export const CREW_READ = 'crew.read';
export const CREW_MANAGE = 'crew.manage';

type Tx = Prisma.TransactionClient;

/** Lookups, tenant scoping and locking shared by the Cluster H services. */
@Injectable()
export class CrewAccessService {
  private key?: Buffer;

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  /** Key for the encrypted document numbers (created on first use). */
  encryptionKey(): Buffer {
    this.key ??= deriveKey(
      this.config.get<string>('DATA_ENCRYPTION_KEY'),
      this.config.get<string>('JWT_SECRET') ?? '',
    );
    return this.key;
  }

  lock(tx: Tx, key: string): Promise<unknown> {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  /** A crew member of the tenant; 404 for one that does not exist or belongs to another tenant. */
  async crewOrThrow(
    tenantId: bigint,
    id: number | bigint,
    db: Tx | DatabaseService = this.db,
  ) {
    const crew = await db.crewMember.findFirst({
      where: { id: BigInt(id), tenantId },
      select: {
        id: true,
        tenantId: true,
        status: { select: { id: true, code: true } },
        crewMemberRoles: { select: { crewRoleId: true } },
      },
    });
    if (!crew) {
      throw new NotFoundException(`Crew member ${id} not found`);
    }
    return crew;
  }

  /** Only people who still work for the tenant may get new documents, leave or duty. */
  assertNotTerminated(
    status: { code: string },
    who = 'This crew member',
  ): void {
    if (status.code === 'TERMINATED') {
      throw new UnprocessableEntityException(
        `${who} has left; their record is read-only`,
      );
    }
  }

  /**
   * Confirms every id is an active CREW_ROLE the tenant can use: a global role,
   * or one for a product type the tenant has enabled.
   */
  async assertCrewRoles(
    tenantId: bigint,
    ids: bigint[],
    field = 'crew_role_id',
  ) {
    if (ids.length === 0) {
      return;
    }
    const unique = [...new Set(ids)];
    const rows = await this.db.lookupDtl.findMany({
      where: {
        id: { in: unique },
        isActive: true,
        lookupMst: { code: 'CREW_ROLE' },
        OR: [
          { productTypeId: null },
          {
            productTypeId: { not: null },
            productType: {
              tenantProductTypes: { some: { tenantId, isActive: true } },
            },
          },
        ],
      },
      select: { id: true },
    });
    const found = new Set(rows.map((r) => r.id));
    const bad = unique.filter((id) => !found.has(id));
    if (bad.length > 0) {
      throw new BadRequestException(`Invalid ${field}: ${bad.join(', ')}`);
    }
  }

  /** Ids of lookup `codes` in `group` (global rows), keyed by code. */
  async idsByCode(
    group: string,
    codes: readonly string[],
  ): Promise<Map<string, bigint>> {
    const rows = await this.db.lookupDtl.findMany({
      where: {
        code: { in: [...codes] },
        isActive: true,
        productTypeId: null,
        lookupMst: { code: group },
      },
      select: { id: true, code: true },
    });
    return new Map(rows.map((r) => [r.code, r.id]));
  }

  async requireId(group: string, code: string): Promise<bigint> {
    const id = (await this.idsByCode(group, [code])).get(code);
    if (!id) {
      throw new UnprocessableEntityException(
        `Lookup ${group}.${code} is not set up; run the seed`,
      );
    }
    return id;
  }
}

/** `YYYY-MM-DD` to the UTC-midnight Date a `@db.Date` column takes. */
export function toDate(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

export function dateOut(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}
