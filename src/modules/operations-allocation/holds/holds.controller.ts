import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  CustomerAuth,
  StaffOrCustomerAuth,
} from '../../customers-integration/customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import {
  createHoldSchema,
  holdListQuerySchema,
  idPathSchema,
  type CreateHoldDto,
  type HoldListQuery,
} from '../dto/operations.dto.js';
import { HoldsService } from './holds.service.js';

/** Customers hold their own seats; staff (hold.create / hold.release) act for the counter. */
@CustomerAuth()
@Controller('holds')
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Get()
  @StaffOrCustomerAuth()
  @ResponseMessage('Holds retrieved successfully')
  list(
    @Query({ schema: holdListQuerySchema }) query: HoldListQuery,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.holds.list(user, query, tenantId);
  }

  @Get(':id')
  @ResponseMessage('Hold retrieved')
  details(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: CustomerPrincipal,
  ) {
    return this.holds.details(user, id);
  }

  @Post()
  @StaffOrCustomerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Seats held successfully')
  create(
    @Body({ schema: createHoldSchema }) dto: CreateHoldDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.holds.create(user, dto, idempotencyKey, tenantId);
  }

  @Delete(':id/release')
  @StaffOrCustomerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  async release(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ): Promise<void> {
    await this.holds.release(user, id, tenantId);
  }
}
