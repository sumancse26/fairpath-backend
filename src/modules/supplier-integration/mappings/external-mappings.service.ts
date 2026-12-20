import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { redactSecrets } from '../common/supplier-rules.js';
import { SUPPLIER_PERMISSION } from '../connections/supplier-connections.service.js';
import type { ExternalMappingListQuery } from '../dto/supplier.dto.js';

const SELECT = {
  id: true,
  tenantId: true,
  connectionId: true,
  internalId: true,
  externalCode: true,
  metadata: true,
  entityTypeId: true,
} satisfies Prisma.ExternalMappingSelect;

type Row = Prisma.ExternalMappingGetPayload<{ select: typeof SELECT }>;

const SORT_FIELDS = {
  id: 'id',
  internal_id: 'internalId',
  external_code: 'externalCode',
};

@Injectable()
export class ExternalMappingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
  ) {}

  /** Platform ids paired with a supplier's codes; a super admin sees all tenants, or one via the tenant header. */
  async list(
    user: AuthUser | undefined,
    query: ExternalMappingListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      SUPPLIER_PERMISSION,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.ExternalMappingWhereInput = {
      ...(tenantId !== undefined && { tenantId }),
      ...(query.connection_id !== undefined && {
        connectionId: BigInt(query.connection_id),
      }),
      ...(query.entity_type_id !== undefined && {
        entityTypeId: BigInt(query.entity_type_id),
      }),
      ...(query.internal_id !== undefined && {
        internalId: BigInt(query.internal_id),
      }),
      ...(query.external_code && { externalCode: query.external_code }),
    };
    const [rows, total] = await Promise.all([
      this.db.externalMapping.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.externalMapping.count({ where }),
    ]);
    return paginated(rows.map(toMapping), total, page, limit);
  }
}

/** The API shape. */
export function toMapping(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    connection_id: Number(r.connectionId),
    entity_type_id: Number(r.entityTypeId),
    internal_id: Number(r.internalId),
    external_code: r.externalCode,
    metadata: redactSecrets(r.metadata ?? {}),
  };
}
