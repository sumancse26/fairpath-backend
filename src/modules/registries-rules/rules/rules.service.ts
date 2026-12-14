import {
  BadRequestException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { paginated, parseSort } from '../common/list.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import type { CreateRuleDto, RuleListQuery } from '../dto/rule.dto.js';
import { assertActionMatchesType } from './rule-validation.js';

const RULE_PERMISSION = 'rule.manage';

const SORT_FIELDS = {
  id: 'id',
  priority: 'priority',
  version: 'version',
  valid_from: 'validFrom',
  valid_to: 'validTo',
};

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  scopeId: true,
  priority: true,
  condition: true,
  action: true,
  validFrom: true,
  validTo: true,
  version: true,
  isActive: true,
  ruleType: { select: { code: true } },
  scopeType: { select: { code: true } },
} satisfies Prisma.RuleSelect;

type Row = Prisma.RuleGetPayload<{ select: typeof SELECT }>;

/** Scopes a platform default (no tenant) may target. */
const PLATFORM_RULE_SCOPES = new Set(['PLATFORM', 'PRODUCT_TYPE']);

@Injectable()
export class RulesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
  ) {}

  /**
   * Rules visible to the caller: their tenant's rules plus platform defaults.
   * A super admin without `X-Tenant-ID` sees everything.
   */
  async list(
    user: AuthUser | undefined,
    query: RuleListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      RULE_PERMISSION,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'priority',
      dir: 'desc',
    });

    const where: Prisma.RuleWhereInput = {
      isActive: query.is_active,
      ...(tenantId !== undefined && {
        OR: [{ tenantId }, { tenantId: null }],
      }),
      ...(query.rule_type && { ruleType: { code: query.rule_type } }),
      ...(query.scope_type && { scopeType: { code: query.scope_type } }),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
    };

    const [rows, total] = await Promise.all([
      this.db.rule.findMany({
        where,
        select: SELECT,
        orderBy: [orderOf(field, dir), { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.rule.count({ where }),
    ]);
    return paginated(rows.map(toRule), total, page, limit);
  }

  /**
   * Creates a rule, or a new version of one. A rule is identified by
   * (tenant, product type, rule type, scope, priority); posting the same
   * identity again supersedes the active row: it is deactivated and the new
   * row carries `version + 1`, so bookings that stored an older rule id keep
   * pointing at the exact version they were priced with.
   *
   * Tenant admins always write tenant rules. A super admin writes a platform
   * default unless `X-Tenant-ID` selects a tenant.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateRuleDto,
    tenantHeader?: string,
  ) {
    const tenantId =
      (await this.tenantAccess.resolve(
        user,
        RULE_PERMISSION,
        tenantHeader,
        false,
      )) ?? null;
    const actorId = this.access.requireUser(user).id;

    const [ruleTypeId, scopeTypeId] = await Promise.all([
      this.lookups.idOf('RULE_TYPE', dto.rule_type, 'rule_type'),
      this.lookups.idOf('SCOPE_TYPE', dto.scope_type, 'scope_type'),
    ]);

    assertActionMatchesType(dto.rule_type, dto.action);

    const validFrom = dto.valid_from ? new Date(dto.valid_from) : null;
    const validTo = dto.valid_to ? new Date(dto.valid_to) : null;
    if (validFrom && validTo && validTo <= validFrom) {
      throw new UnprocessableEntityException('valid_to must be after valid_from');
    }

    const now = new Date();
    if (dto.is_active && validTo && validTo <= now) {
      throw new UnprocessableEntityException(
        'An active rule cannot already be expired (valid_to is in the past)',
      );
    }

    const productTypeId = dto.product_type_id ? BigInt(dto.product_type_id) : null;
    if (
      dto.scope_type === 'PRODUCT_TYPE' &&
      productTypeId !== null &&
      BigInt(dto.scope_id) !== productTypeId
    ) {
      throw new UnprocessableEntityException(
        'scope_id must equal product_type_id for PRODUCT_TYPE scope',
      );
    }
    await this.assertProductType(productTypeId, tenantId);

    const scopeId = BigInt(dto.scope_id);
    await this.assertScope(dto.scope_type, scopeId, tenantId);

    const row = await this.db.$transaction(async (tx) => {
      const identity: Prisma.RuleWhereInput = {
        tenantId,
        productTypeId,
        ruleTypeId,
        scopeTypeId,
        scopeId,
        priority: dto.priority,
      };
      // Serialise writers of the same rule identity so versions stay unique
      // and only one row per identity is ever active.
      const lockKey = [
        tenantId ?? 'platform',
        productTypeId ?? 0,
        ruleTypeId,
        scopeTypeId,
        scopeId,
        dto.priority,
      ].join(':');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

      const previous = await tx.rule.findFirst({
        where: identity,
        orderBy: { version: 'desc' },
        select: SELECT,
      });

      if (dto.is_active) {
        if (validFrom && validFrom > now) {
          // Scheduled change: the old version keeps applying until the new
          // one starts, so there is no gap in coverage.
          await tx.rule.updateMany({
            where: {
              ...identity,
              isActive: true,
              OR: [{ validTo: null }, { validTo: { gt: validFrom } }],
            },
            data: { validTo: validFrom },
          });
        } else {
          await tx.rule.updateMany({
            where: { ...identity, isActive: true },
            data: { isActive: false },
          });
        }
      }

      const created = await tx.rule.create({
        data: {
          tenantId,
          productTypeId,
          ruleTypeId,
          scopeTypeId,
          scopeId,
          priority: dto.priority,
          condition: dto.condition as Prisma.InputJsonValue,
          action: dto.action as Prisma.InputJsonValue,
          validFrom,
          validTo,
          version: (previous?.version ?? 0) + 1,
          isActive: dto.is_active,
        },
        select: SELECT,
      });

      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: previous ? 'UPDATE' : 'CREATE',
        entity: 'RULE',
        entityId: created.id,
        diff: {
          before: previous ? toRule(previous) : null,
          after: toRule(created),
        } as Prisma.InputJsonValue,
      });
      return { created, previous };
    });

    return {
      ...toRule(row.created),
      supersedes: row.previous ? Number(row.previous.id) : null,
    };
  }

  private async assertProductType(
    productTypeId: bigint | null,
    tenantId: bigint | null,
  ): Promise<void> {
    if (productTypeId === null) {
      return;
    }
    const pt = await this.db.productType.findUnique({
      where: { id: productTypeId },
      select: { isActive: true },
    });
    if (!pt) {
      throw new BadRequestException(`Invalid product_type_id: ${productTypeId}`);
    }
    if (!pt.isActive) {
      throw new UnprocessableEntityException('Product type is not active');
    }
    if (tenantId !== null) {
      const enabled = await this.db.tenantProductType.findUnique({
        where: { tenantId_productTypeId: { tenantId, productTypeId } },
        select: { isActive: true },
      });
      if (!enabled?.isActive) {
        throw new UnprocessableEntityException(
          'Product type is not enabled for this tenant',
        );
      }
    }
  }

  /** The scope must be consistent with who owns the rule and point at a real record. */
  private async assertScope(
    scopeType: string,
    scopeId: bigint,
    tenantId: bigint | null,
  ): Promise<void> {
    if (tenantId === null && !PLATFORM_RULE_SCOPES.has(scopeType)) {
      throw new UnprocessableEntityException(
        `A platform rule cannot use scope ${scopeType}; select a tenant with X-Tenant-ID`,
      );
    }
    if (tenantId !== null && scopeType === 'PLATFORM') {
      throw new UnprocessableEntityException(
        'Tenants cannot create PLATFORM-scoped rules',
      );
    }

    if (scopeType === 'PLATFORM') {
      if (scopeId !== 0n) {
        throw new UnprocessableEntityException('PLATFORM scope requires scope_id 0');
      }
      return;
    }
    if (scopeId === 0n) {
      throw new UnprocessableEntityException(
        `scope_id is required for scope ${scopeType}`,
      );
    }

    const owned = tenantId === null ? {} : { tenantId };
    const where = { id: scopeId, ...owned };
    let found: unknown;
    switch (scopeType) {
      case 'TENANT':
        // A tenant rule may only be scoped to its own tenant.
        found =
          tenantId !== null && scopeId !== tenantId
            ? null
            : await this.db.tenant.findUnique({
                where: { id: scopeId },
                select: { id: true },
              });
        break;
      case 'PRODUCT_TYPE':
        found = await this.db.productType.findUnique({
          where: { id: scopeId },
          select: { id: true },
        });
        break;
      case 'BRANCH':
        found = await this.db.branch.findFirst({ where, select: { id: true } });
        break;
      case 'AGENT':
        found = await this.db.agent.findFirst({ where, select: { id: true } });
        break;
      case 'SERVICE_LINE':
        found = await this.db.serviceLine.findFirst({ where, select: { id: true } });
        break;
      case 'RESOURCE':
        found = await this.db.resource.findFirst({ where, select: { id: true } });
        break;
      case 'TRIP':
        found = await this.db.trip.findFirst({ where, select: { id: true } });
        break;
      case 'OFFERING':
        // Offerings can be platform-owned (tenantId null) and shared.
        found = await this.db.offering.findFirst({
          where:
            tenantId === null
              ? { id: scopeId }
              : { id: scopeId, OR: [{ tenantId }, { tenantId: null }] },
          select: { id: true },
        });
        break;
      default:
        throw new UnprocessableEntityException(
          `Scope ${scopeType} is not supported for rules`,
        );
    }
    if (!found) {
      throw new BadRequestException(
        `scope_id ${scopeId} does not match an existing ${scopeType}`,
      );
    }
  }
}

const NULLABLE_SORTS = new Set(['validFrom', 'validTo']);

/** Nullable columns sort with NULLs last in both directions. */
function orderOf(field: string, dir: 'asc' | 'desc') {
  return NULLABLE_SORTS.has(field)
    ? { [field]: { sort: dir, nulls: 'last' as const } }
    : { [field]: dir };
}

function toRule(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: r.tenantId === null ? null : Number(r.tenantId),
    product_type_id: r.productTypeId === null ? null : Number(r.productTypeId),
    rule_type: r.ruleType.code,
    scope_type: r.scopeType.code,
    scope_id: Number(r.scopeId),
    priority: r.priority,
    condition: r.condition,
    action: r.action,
    valid_from: r.validFrom ? r.validFrom.toISOString() : null,
    valid_to: r.validTo ? r.validTo.toISOString() : null,
    version: r.version,
    is_active: r.isActive,
  };
}
