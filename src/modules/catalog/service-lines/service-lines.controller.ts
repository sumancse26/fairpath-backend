import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createServiceLineSchema,
  serviceLineListQuerySchema,
  type CreateServiceLineDto,
  type ServiceLineListQuery,
} from '../dto/catalog.dto.js';
import { ServiceLinesService } from './service-lines.service.js';

@Controller('service-lines')
export class ServiceLinesController {
  constructor(private readonly serviceLines: ServiceLinesService) {}

  @Get()
  @ResponseMessage('Service lines retrieved successfully')
  list(
    @Query({ schema: serviceLineListQuerySchema }) query: ServiceLineListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.serviceLines.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Service line created successfully')
  create(
    @Body({ schema: createServiceLineSchema }) dto: CreateServiceLineDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.serviceLines.create(user, dto, tenantId);
  }
}
