import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CATALOG_READ,
  CatalogAccessService,
  FARE_MANAGE,
  idOrNull,
} from '../common/catalog-access.service.js';
import type {
  CreateFareRuleDto,
  FareRuleListQuery,
} from '../dto/catalog.dto.js';

const SORT_FIELDS = {
  id: 'id',
  priority: 'priority',
  amount: 'amount',
  version: 'version',
  valid_from: 'validFrom',
  valid_to: 'validTo',
};
const NULLABLE_SORTS = new Set(['validFrom', 'validTo']);

const SELECT = {
  id: true,
  tenantId: true,
  offeringId: true,
  serviceLineId: true,
  amount: true,
  percent: true,
  condition: true,
  priority: true,
  validFrom: true,
  validTo: true,
  isActive: true,
  version: true,
  componentType: { select: { code: true } },
  currency: { select: { code: true } },
} satisfies Prisma.FareRuleSelect;

type Row = Prisma.FareRuleGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class FareRulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: FareRuleListQuery,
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
      field: 'priority',
      dir: 'desc',
    });
    const where: Prisma.FareRuleWhereInput = {
      isActive: query.is_active,
      ...this.catalog.tenantFilter(tenantId),
      ...(query.offering_id !== undefined && {
        offeringId: BigInt(query.offering_id),
      }),
      ...(query.service_line_id !== undefined && {
        serviceLineId: BigInt(query.service_line_id),
      }),
      ...(query.component_type && {
        componentType: { code: query.component_type },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.fareRule.findMany({
        where,
        select: SELECT,
        orderBy: [
          NULLABLE_SORTS.has(field)
            ? { [field]: { sort: dir, nulls: 'last' as const } }
            : { [field]: dir },
          { id: 'asc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.fareRule.count({ where }),
    ]);
    return paginated(rows.map(toFareRule), total, page, limit);
  }

  /**
   * Creates a fare component, or a new version of one. A fare rule is
   * identified by (tenant, offering, service line, component type, priority);
   * posting the same identity again supersedes the active row: it is
   * deactivated and the new row carries `version + 1`, so bookings that stored
   * an older fare rule id keep pointing at the exact version they were priced with.
   *
   * With `dto.id` set it updates that rule the same way: the id must be the
   * current version of a rule of this tenant, whose identity the body keeps,
   * and the result is a new row superseding it (`supersedes` is that id).
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateFareRuleDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      FARE_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;

    const percent = dto.percent ?? 0;
    if (dto.amount === 0 && percent === 0) {
      throw new UnprocessableEntityException(
        'Either amount or percent must be above 0',
      );
    }
    if (dto.component_type === 'BASE' && dto.amount === 0) {
      throw new UnprocessableEntityException(
        'A BASE fare needs an amount above 0',
      );
    }
    const validFrom = dto.valid_from ? new Date(dto.valid_from) : null;
    const validTo = dto.valid_to ? new Date(dto.valid_to) : null;
    if (validFrom && validTo && validTo <= validFrom) {
      throw new UnprocessableEntityException(
        'valid_to must be after valid_from',
      );
    }
    const now = new Date();
    if (dto.is_active && validTo && validTo <= now) {
      throw new UnprocessableEntityException(
        'An active fare rule cannot already be expired (valid_to is in the past)',
      );
    }

    const offering = await this.catalog.assertOffering(
      BigInt(dto.offering_id),
      tenantId,
    );
    const serviceLineId = dto.service_line_id
      ? BigInt(dto.service_line_id)
      : null;
    if (serviceLineId !== null) {
      const line = await this.db.serviceLine.findFirst({
        where: { id: serviceLineId, tenantId },
        select: { productTypeId: true },
      });
      if (!line) {
        throw new BadRequestException(
          `Invalid service_line_id: ${dto.service_line_id}`,
        );
      }
      if (line.productTypeId !== offering.productTypeId) {
        throw new UnprocessableEntityException(
          'Service line and offering belong to different product types',
        );
      }
    }

    const componentTypeId = await this.lookups.idOf(
      'PRICE_COMPONENT_TYPE',
      dto.component_type,
      'component_type',
    );
    const currency = await this.db.currency.findUnique({
      where: { code: dto.currency },
      select: { id: true },
    });
    if (!currency) {
      throw new BadRequestException(`Invalid currency: ${dto.currency}`);
    }

    if (dto.id != null) {
      const target = await this.db.fareRule.findFirst({
        where: { id: BigInt(dto.id), tenantId },
        select: {
          offeringId: true,
          serviceLineId: true,
          componentTypeId: true,
          priority: true,
        },
      });
      if (!target) {
        throw new NotFoundException(`Fare rule ${dto.id} not found`);
      }
      if (
        target.offeringId !== offering.id ||
        target.serviceLineId !== serviceLineId ||
        target.componentTypeId !== componentTypeId ||
        target.priority !== dto.priority
      ) {
        throw new UnprocessableEntityException(
          'offering_id, service_line_id, component_type and priority identify a fare rule and cannot be changed; create a new fare rule instead',
        );
      }
    }

    const row = await this.db.$transaction(async (tx) => {
      const identity: Prisma.FareRuleWhereInput = {
        tenantId,
        offeringId: offering.id,
        serviceLineId,
        componentTypeId,
        priority: dto.priority,
      };
      await this.catalog.lock(
        tx,
        [
          'fare-rule',
          tenantId,
          offering.id,
          serviceLineId ?? 0,
          componentTypeId,
          dto.priority,
        ].join(':'),
      );

      const previous = await tx.fareRule.findFirst({
        where: identity,
        orderBy: { version: 'desc' },
        select: SELECT,
      });
      if (dto.id != null && previous?.id !== BigInt(dto.id)) {
        throw new ConflictException(
          `Fare rule ${dto.id} has been superseded by version ${previous?.version}; update fare rule ${previous?.id}`,
        );
      }

      if (dto.is_active) {
        if (validFrom && validFrom > now) {
          // Scheduled change: the old version keeps applying until the new
          // one starts, so there is no gap in pricing.
          await tx.fareRule.updateMany({
            where: {
              ...identity,
              isActive: true,
              OR: [{ validTo: null }, { validTo: { gt: validFrom } }],
            },
            data: { validTo: validFrom },
          });
        } else {
          await tx.fareRule.updateMany({
            where: { ...identity, isActive: true },
            data: { isActive: false },
          });
        }
      }

      const created = await tx.fareRule.create({
        data: {
          tenantId,
          offeringId: offering.id,
          serviceLineId,
          componentTypeId,
          amount: BigInt(dto.amount),
          percent,
          condition: dto.condition as Prisma.InputJsonValue,
          priority: dto.priority,
          currencyId: currency.id,
          validFrom,
          validTo,
          isActive: dto.is_active,
          version: (previous?.version ?? 0) + 1,
        },
        select: SELECT,
      });

      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: previous ? 'UPDATE' : 'CREATE',
        entity: 'FARE_RULE',
        entityId: created.id,
        diff: {
          before: previous ? toFareRule(previous) : null,
          after: toFareRule(created),
        } as Prisma.InputJsonValue,
      });
      return { created, previous };
    });

    return {
      ...toFareRule(row.created),
      supersedes: row.previous ? Number(row.previous.id) : null,
    };
  }
}

function toFareRule(r: Row) {
  const percent = Number(r.percent);
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    offering_id: Number(r.offeringId),
    service_line_id: idOrNull(r.serviceLineId),
    component_type: r.componentType.code,
    amount: Number(r.amount),
    percent: percent === 0 ? null : percent,
    condition: r.condition ?? {},
    priority: r.priority,
    currency: r.currency.code,
    valid_from: r.validFrom ? r.validFrom.toISOString() : null,
    valid_to: r.validTo ? r.validTo.toISOString() : null,
    is_active: r.isActive,
    version: r.version,
  };
}
