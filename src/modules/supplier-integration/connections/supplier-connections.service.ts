import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  checkEndpoint,
  connectionLimit,
  redactSecrets,
} from '../common/supplier-rules.js';
import type {
  CreateSupplierConnectionDto,
  SupplierConnectionListQuery,
} from '../dto/supplier.dto.js';

export const SUPPLIER_PERMISSION = 'supplier.manage';
const FEATURE_KEY = 'SUPPLIER_INTEGRATION';

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  supplierName: true,
  apiEndpoint: true,
  config: true,
  createdAt: true,
  version: true,
  supplyModeId: true,
  authTypeId: true,
  statusId: true,
} satisfies Prisma.SupplierConnectionSelect;

type Row = Prisma.SupplierConnectionGetPayload<{ select: typeof SELECT }>;

const SORT_FIELDS = {
  id: 'id',
  supplier_name: 'supplierName',
  created_at: 'createdAt',
};

@Injectable()
export class SupplierConnectionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly lookups: LookupResolver,
    private readonly config: ConfigService,
  ) {}

  /** A tenant's supplier connections; a super admin sees all, or one tenant via the tenant header. */
  async list(
    user: AuthUser | undefined,
    query: SupplierConnectionListQuery,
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
      dir: 'desc',
    });
    const where: Prisma.SupplierConnectionWhereInput = {
      ...(tenantId !== undefined && { tenantId }),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.supply_mode_id !== undefined && {
        supplyModeId: BigInt(query.supply_mode_id),
      }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
      ...(query.q && {
        supplierName: { contains: query.q, mode: 'insensitive' },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.supplierConnection.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.supplierConnection.count({ where }),
    ]);
    return paginated(rows.map(toConnection), total, page, limit);
  }

  /**
   * Registers a supplier connection for the tenant. The plan must include
   * SUPPLIER_INTEGRATION (and have room under its `max_connections`), the
   * product type must be enabled for the tenant, and a tenant cannot register
   * the same supplier twice for one product type.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateSupplierConnectionDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      SUPPLIER_PERMISSION,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);

    const endpoint = checkEndpoint(
      dto.api_endpoint,
      this.config.get<string>('NODE_ENV') === 'production',
    );
    if ('problem' in endpoint) {
      throw new BadRequestException(
        `Invalid api_endpoint: ${endpoint.problem}`,
      );
    }
    const [supplyModeId, authTypeId, statusId, offered] = await Promise.all([
      this.lookups.assertId(
        'SUPPLY_MODE',
        BigInt(dto.supply_mode_id),
        'supply_mode_id',
      ),
      this.lookups.assertId(
        'SUPPLIER_AUTH_TYPE',
        BigInt(dto.auth_type_id),
        'auth_type_id',
      ),
      this.lookups.assertId(
        'CONNECTION_STATUS',
        BigInt(dto.status_id),
        'status_id',
      ),
      this.db.tenantProductType.findFirst({
        where: {
          tenantId,
          productTypeId: BigInt(dto.product_type_id),
          isActive: true,
        },
        select: { productTypeId: true },
      }),
    ]);
    if (!offered) {
      throw new BadRequestException(
        `Invalid product_type_id: ${dto.product_type_id}`,
      );
    }
    // Seats from the platform's own fleet are not supplier seats.
    const modeCode = (await this.lookups.codesOf([supplyModeId])).get(
      supplyModeId,
    );
    if (modeCode === 'PLATFORM_OWNED') {
      throw new UnprocessableEntityException(
        'A supplier connection supplies seats from outside; use a supplier real-time or seat block supply mode',
      );
    }

    const feature = await this.db.planFeature.findFirst({
      where: {
        isEnabled: true,
        feature: { featureKey: FEATURE_KEY },
        plan: { tenants: { some: { id: tenantId } } },
      },
      select: { config: true },
    });
    if (!feature) {
      throw new ForbiddenException(
        'Supplier integration is not included in this tenant’s plan',
      );
    }
    const limit = connectionLimit(feature.config);

    const row = await this.db.$transaction(async (tx) => {
      // Serialises the limit and duplicate checks below per tenant.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`supplier-connection:${tenantId}`}, 0))`;

      if (limit !== null) {
        const used = await tx.supplierConnection.count({ where: { tenantId } });
        if (used >= limit) {
          throw new UnprocessableEntityException(
            `The plan allows ${limit} supplier connection${limit === 1 ? '' : 's'}; ${used} already exist`,
          );
        }
      }
      const duplicate = await tx.supplierConnection.findFirst({
        where: {
          tenantId,
          productTypeId: BigInt(dto.product_type_id),
          supplierName: { equals: dto.supplier_name, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException(
          `This supplier is already connected for the product type (connection ${duplicate.id})`,
        );
      }

      const created = await tx.supplierConnection.create({
        data: {
          tenantId,
          productTypeId: BigInt(dto.product_type_id),
          supplierName: dto.supplier_name,
          supplyModeId,
          apiEndpoint: endpoint.url,
          authTypeId,
          statusId,
          config: dto.config as Prisma.InputJsonValue,
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'CREATE',
        entity: 'SUPPLIER_CONNECTION',
        entityId: created.id,
        diff: { after: toConnection(created) } as Prisma.InputJsonValue,
      });
      return created;
    });
    return toConnection(row);
  }
}

/** The API shape. Credential-looking values in `config` are masked, here and in the audit trail. */
export function toConnection(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    supplier_name: r.supplierName,
    supply_mode_id: Number(r.supplyModeId),
    api_endpoint: r.apiEndpoint,
    auth_type_id: Number(r.authTypeId),
    status_id: Number(r.statusId),
    config: redactSecrets(r.config ?? {}),
    created_at: r.createdAt.toISOString(),
    version: r.version,
  };
}
