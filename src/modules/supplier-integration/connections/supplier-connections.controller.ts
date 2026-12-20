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
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import {
  createSupplierConnectionSchema,
  supplierConnectionListQuerySchema,
  type CreateSupplierConnectionDto,
  type SupplierConnectionListQuery,
} from '../dto/supplier.dto.js';
import { SupplierConnectionsService } from './supplier-connections.service.js';

@Controller('supplier-connections')
export class SupplierConnectionsController {
  constructor(private readonly connections: SupplierConnectionsService) {}

  @Get()
  @ResponseMessage('Supplier connections retrieved successfully')
  list(
    @Query({ schema: supplierConnectionListQuerySchema })
    query: SupplierConnectionListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.connections.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Supplier connection created successfully')
  create(
    @Body({ schema: createSupplierConnectionSchema })
    dto: CreateSupplierConnectionDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.connections.create(user, dto, tenantId);
  }
}
