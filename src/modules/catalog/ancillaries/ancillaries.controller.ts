import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  ancillaryListQuerySchema,
  type AncillaryListQuery,
} from '../dto/catalog.dto.js';
import { AncillariesService } from './ancillaries.service.js';

@Controller('ancillaries')
export class AncillariesController {
  constructor(private readonly ancillaries: AncillariesService) {}

  @Get()
  @ResponseMessage('Ancillaries retrieved successfully')
  list(
    @Query({ schema: ancillaryListQuerySchema }) query: AncillaryListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.ancillaries.list(user, query, tenantId);
  }
}
