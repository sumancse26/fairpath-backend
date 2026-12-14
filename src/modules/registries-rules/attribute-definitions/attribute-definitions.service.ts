import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { paginated, parseSort } from '../common/list.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import type {
  AttributeDefinitionListQuery,
  CreateAttributeDefinitionDto,
} from '../dto/attribute-definition.dto.js';
import { assertValidationMatchesType } from './attribute-validation.js';

const SORT_FIELDS = { id: 'id', key: 'key', schema_version: 'schemaVersion' };

const SELECT = {
  id: true,
  productTypeId: true,
  key: true,
  validation: true,
  isRequired: true,
  isSearchable: true,
  isEncrypted: true,
  schemaVersion: true,
  isActive: true,
  entityType: { select: { code: true } },
  dataType: { select: { code: true } },
  visibility: { select: { code: true } },
} satisfies Prisma.AttributeDefinitionSelect;

type Row = Prisma.AttributeDefinitionGetPayload<{ select: typeof SELECT }>;

@Injectable()
export class AttributeDefinitionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly access: RegistryAccessService,
  ) {}

  async list(query: AttributeDefinitionListQuery) {
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'asc',
    });
    const where: Prisma.AttributeDefinitionWhereInput = {
      ...(query.entity_type && { entityType: { code: query.entity_type } }),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.is_active !== undefined && { isActive: query.is_active }),
    };
    const [rows, total] = await Promise.all([
      this.db.attributeDefinition.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.attributeDefinition.count({ where }),
    ]);
    return paginated(rows.map(toAttributeDefinition), total, page, limit);
  }

  /**
   * Registers a new attribute. Definitions are platform-wide registry data, so
   * only `platform.config.manage` holders may add them. A key is unique per
   * (product type, entity type); re-registering it is a 409.
   */
  async create(user: AuthUser | undefined, dto: CreateAttributeDefinitionDto) {
    const actor = await this.access.assertPermission(
      user,
      'platform.config.manage',
    );

    const [entityTypeId, dataTypeId, visibilityId] = await Promise.all([
      this.lookups.idOf('ENTITY_TYPE', dto.entity_type, 'entity_type'),
      this.lookups.idOf('DATA_TYPE', dto.data_type, 'data_type'),
      this.lookups.idOf('VISIBILITY', dto.visibility, 'visibility'),
    ]);

    assertValidationMatchesType(dto.data_type, dto.validation);

    if (dto.is_encrypted && dto.is_searchable) {
      throw new UnprocessableEntityException(
        'An encrypted attribute cannot be searchable',
      );
    }
    if (dto.is_encrypted && dto.visibility === 'PUBLIC') {
      throw new UnprocessableEntityException(
        'An encrypted attribute cannot have PUBLIC visibility',
      );
    }

    const productTypeId = dto.product_type_id ? BigInt(dto.product_type_id) : null;
    if (productTypeId !== null) {
      const pt = await this.db.productType.findUnique({
        where: { id: productTypeId },
        select: { isActive: true },
      });
      if (!pt) {
        throw new BadRequestException(
          `Invalid product_type_id: ${dto.product_type_id}`,
        );
      }
      if (!pt.isActive) {
        throw new UnprocessableEntityException('Product type is not active');
      }
    }

    try {
      const row = await this.db.$transaction(async (tx) => {
        // Concurrent creates of the same key must not both pass the check.
        const lockKey = `attr:${productTypeId ?? 0}:${entityTypeId}:${dto.key}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        // NULL product types are distinct to Postgres, so check by hand.
        const dup = await tx.attributeDefinition.findFirst({
          where: { productTypeId, entityTypeId, key: dto.key },
          select: { id: true },
        });
        if (dup) {
          throw new ConflictException(
            `Attribute "${dto.key}" already exists for this entity type`,
          );
        }
        const created = await tx.attributeDefinition.create({
          data: {
            productTypeId,
            entityTypeId,
            key: dto.key,
            dataTypeId,
            validation: dto.validation
              ? (dto.validation as Prisma.InputJsonObject)
              : Prisma.JsonNull,
            isRequired: dto.is_required,
            isSearchable: dto.is_searchable,
            isEncrypted: dto.is_encrypted,
            visibilityId,
            schemaVersion: 1,
            isActive: dto.is_active,
          },
          select: SELECT,
        });
        await this.access.audit(tx, {
          tenantId: null,
          actorId: actor.id,
          action: 'CREATE',
          entity: 'ATTRIBUTE_DEFINITION',
          entityId: created.id,
          diff: { after: toAttributeDefinition(created) } as Prisma.InputJsonValue,
        });
        return created;
      });
      return toAttributeDefinition(row);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        throw new BadRequestException('Referenced record does not exist');
      }
      throw e;
    }
  }
}

function toAttributeDefinition(r: Row) {
  return {
    id: Number(r.id),
    product_type_id: r.productTypeId === null ? null : Number(r.productTypeId),
    entity_type: r.entityType.code,
    key: r.key,
    data_type: r.dataType.code,
    validation: r.validation,
    is_required: r.isRequired,
    is_searchable: r.isSearchable,
    is_encrypted: r.isEncrypted,
    visibility: r.visibility.code,
    schema_version: r.schemaVersion,
    is_active: r.isActive,
  };
}
