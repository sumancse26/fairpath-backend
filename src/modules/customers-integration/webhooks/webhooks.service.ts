import { ConflictException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DatabaseService } from '../../../database/database.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../common/lookup-resolver.service.js';
import { TenantAccessService } from '../common/tenant-access.service.js';
import type { ListQuery } from '../dto/api-key.dto.js';
import type { CreateWebhookDto } from '../dto/webhook.dto.js';

const PERMISSION = 'webhook.manage';

/** `secret` is deliberately not selected: it is shown once, at creation. */
const WEBHOOK_SELECT = {
  id: true,
  tenantId: true,
  url: true,
  eventTypeIds: true,
  isActive: true,
} satisfies Prisma.WebhookEndpointSelect;

type WebhookRow = Prisma.WebhookEndpointGetPayload<{
  select: typeof WEBHOOK_SELECT;
}>;

@Injectable()
export class WebhooksService {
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
    const where: Prisma.WebhookEndpointWhereInput = {
      ...(tenantId !== undefined && { tenantId }),
    };

    const [total, rows] = await Promise.all([
      this.db.webhookEndpoint.count({ where }),
      this.db.webhookEndpoint.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { id: query.sort?.toLowerCase().endsWith(':asc') ? 'asc' : 'desc' },
        select: WEBHOOK_SELECT,
      }),
    ]);

    const eventCodes = await this.lookups.codesOf(
      rows.flatMap((row) => row.eventTypeIds),
    );
    return {
      data: rows.map((row) => this.toWebhook(row, eventCodes)),
      meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
    };
  }

  /** The signing secret is returned once; receivers use it to verify deliveries. */
  async create(user: AuthUser, dto: CreateWebhookDto, tenantHeader?: string) {
    const tenantId = (await this.access.resolve(
      user,
      PERMISSION,
      tenantHeader,
      true,
    ))!;

    // Two subscriptions to one URL would deliver every event twice.
    const duplicate = await this.db.webhookEndpoint.findFirst({
      where: { tenantId, url: dto.url },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(
        `A webhook for this URL already exists (id ${duplicate.id})`,
      );
    }

    const eventTypeIds = await this.lookups.idsOf(
      'EVENT_TYPE',
      dto.event_types,
      'event_types',
    );
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;

    const row = await this.db.webhookEndpoint.create({
      data: {
        tenantId,
        url: dto.url,
        secret,
        eventTypeIds,
        isActive: dto.is_active,
      },
      select: WEBHOOK_SELECT,
    });

    const eventCodes = await this.lookups.codesOf(row.eventTypeIds);
    return { ...this.toWebhook(row, eventCodes), secret };
  }

  private toWebhook(row: WebhookRow, eventCodes: Map<bigint, string>) {
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      url: row.url,
      event_types: row.eventTypeIds.flatMap((id) => eventCodes.get(id) ?? []),
      is_active: row.isActive,
    };
  }
}
