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
import {
  createApiKeySchema,
  listQuerySchema,
  type CreateApiKeyDto,
  type ListQuery,
} from '../dto/api-key.dto.js';
import { ApiKeysService } from './api-keys.service.js';

@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  @ResponseMessage('API keys retrieved successfully')
  list(
    @Query({ schema: listQuerySchema }) query: ListQuery,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.apiKeys.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('API key generated; store the secret now, it is shown once')
  create(
    @Body({ schema: createApiKeySchema }) dto: CreateApiKeyDto,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.apiKeys.create(user, dto, tenantId);
  }
}
