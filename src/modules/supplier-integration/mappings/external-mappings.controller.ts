import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import {
  externalMappingListQuerySchema,
  type ExternalMappingListQuery,
} from '../dto/supplier.dto.js';
import { ExternalMappingsService } from './external-mappings.service.js';

@Controller('external-mappings')
export class ExternalMappingsController {
  constructor(private readonly mappings: ExternalMappingsService) {}

  @Get()
  @ResponseMessage('External mappings retrieved successfully')
  list(
    @Query({ schema: externalMappingListQuerySchema })
    query: ExternalMappingListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.mappings.list(user, query, tenantId);
  }
}
