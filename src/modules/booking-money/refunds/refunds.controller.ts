import {
  Body,
  Controller,
  Get,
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
  completeRefundSchema,
  idPathSchema,
  refundListQuerySchema,
  rejectRefundSchema,
  type CompleteRefundDto,
  type RefundListQuery,
  type RejectRefundDto,
} from '../dto/booking.dto.js';
import { RefundsService } from './refunds.service.js';

@Controller('refunds')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Get()
  @ResponseMessage('Refunds retrieved successfully')
  list(
    @Query({ schema: refundListQuerySchema }) query: RefundListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.refunds.list(user, query, tenantId);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Refund approved successfully')
  approve(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.refunds.approve(user, id, tenantId);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Refund rejected successfully')
  reject(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: rejectRefundSchema }) dto: RejectRefundDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.refunds.reject(user, id, dto.reason, tenantId);
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Refund sent again')
  retry(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.refunds.retry(user, id, tenantId);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Refund marked complete')
  complete(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: completeRefundSchema }) dto: CompleteRefundDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.refunds.complete(user, id, dto.note, tenantId);
  }
}
