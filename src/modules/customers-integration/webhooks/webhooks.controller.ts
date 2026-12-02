import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { listQuerySchema, type ListQuery } from '../dto/api-key.dto.js';
import {
  createWebhookSchema,
  type CreateWebhookDto,
} from '../dto/webhook.dto.js';
import { WebhooksService } from './webhooks.service.js';

@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @ResponseMessage('Webhook endpoints retrieved successfully')
  list(
    @Query({ schema: listQuerySchema }) query: ListQuery,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.webhooks.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Webhook registered; store the signing secret now, it is shown once')
  create(
    @Body({ schema: createWebhookSchema }) dto: CreateWebhookDto,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.webhooks.create(user, dto, tenantId);
  }
}
