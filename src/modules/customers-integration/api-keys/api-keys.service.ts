import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseService } from '../../../database/database.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../common/lookup-resolver.service.js';
import { TenantAccessService } from '../common/tenant-access.service.js';
import type { CreateApiKeyDto, ListQuery } from '../dto/api-key.dto.js';

const PERMISSION = 'apikey.manage';

const API_KEY_ARGS = {
  select: {
    id: true,
    tenantId: true,
    agentId: true,
    publicKey: true,
    allowedOrigins: true,
    scopeIds: true,
    isActive: true,
    createdAt: true,
    keyType: { select: { code: true } },
  },
} satisfies Prisma.ApiKeyDefaultArgs;

type ApiKeyRow = Prisma.ApiKeyGetPayload<typeof API_KEY_ARGS>;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: TenantAccessService,
    private readonly lookups: LookupResolver,
  ) {}

  async list(user: AuthUser, query: ListQuery, tenantHeader?: string) {
    const tenantId = await this.access.resolve(
      user,
      PERMISSION,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const where: Prisma.ApiKeyWhereInput = {
      ...(tenantId !== undefined && { tenantId }),
    };

    const [total, rows] = await Promise.all([
      this.db.apiKey.count({ where }),
      this.db.apiKey.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.parseSort(query.sort),
        ...API_KEY_ARGS,
      }),
    ]);

    const scopeCodes = await this.lookups.codesOf(
      rows.flatMap((row) => row.scopeIds),
    );
    return {
      data: rows.map((row) => this.toApiKey(row, scopeCodes)),
      meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
    };
  }

  /** The secret is returned here once; only its hash is stored. */
  async create(user: AuthUser, dto: CreateApiKeyDto, tenantHeader?: string) {
    const tenantId = (await this.access.resolve(
      user,
      PERMISSION,
      tenantHeader,
      true,
    ))!;

    const agentId = dto.agent_id ? BigInt(dto.agent_id) : null;
    if (agentId !== null) {
      const agent = await this.db.agent.findFirst({
        where: { id: agentId, tenantId },
        select: { id: true, status: { select: { code: true } } },
      });
      if (!agent) {
        throw new BadRequestException(`Agent ${dto.agent_id} not found`);
      }
      // A suspended or inactive agent must not get fresh credentials.
      if (agent.status.code !== 'ACTIVE') {
        throw new BadRequestException(`Agent ${dto.agent_id} is not active`);
      }
    }

    const [keyTypeId, scopeIds] = await Promise.all([
      this.lookups.idOf('API_KEY_TYPE', dto.key_type, 'key_type'),
      this.lookups.idsOf('API_SCOPE', dto.scopes, 'scopes'),
    ]);

    const publicKey = `pk_live_${randomBytes(12).toString('hex')}`;
    const secretKey = `sk_live_${randomBytes(24).toString('base64url')}`;

    const row = await this.db.apiKey.create({
      data: {
        tenantId,
        agentId,
        keyTypeId,
        publicKey,
        secretHash: createHash('sha256').update(secretKey).digest('hex'),
        allowedOrigins: [...new Set(dto.allowed_origins)],
        scopeIds,
        isActive: dto.is_active,
      },
      ...API_KEY_ARGS,
    });

    const scopeCodes = await this.lookups.codesOf(row.scopeIds);
    return {
      // Flat, like the webhook response: the global interceptor adds the
      // outer `data`, so nesting here would give clients `data.data`.
      ...this.toApiKey(row, scopeCodes),
      // A publishable key is public by design and has no usable secret.
      secret_key: dto.key_type === 'PUBLISHABLE' ? null : secretKey,
    };
  }

  private toApiKey(row: ApiKeyRow, scopeCodes: Map<bigint, string>) {
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      agent_id: row.agentId === null ? null : Number(row.agentId),
      key_type: row.keyType.code,
      public_key: row.publicKey,
      allowed_origins: row.allowedOrigins,
      scopes: row.scopeIds.flatMap((id) => scopeCodes.get(id) ?? []),
      is_active: row.isActive,
      created_at: row.createdAt.toISOString(),
    };
  }

  private parseSort(sort?: string): Prisma.ApiKeyOrderByWithRelationInput {
    const [field, dir] = sort?.split(':') ?? [];
    const direction = dir?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    return field?.toLowerCase() === 'id'
      ? { id: direction }
      : { createdAt: direction };
  }
}
