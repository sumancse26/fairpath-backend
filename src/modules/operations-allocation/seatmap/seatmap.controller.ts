import { Controller, Get, Param, Query } from '@nestjs/common';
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
  idPathSchema,
  seatmapQuerySchema,
  type SeatmapQuery,
} from '../dto/operations.dto.js';
import { SeatmapService } from './seatmap.service.js';

/** Seat map of a trip; customers see only the pools of their channel. */
@CustomerAuth()
@Controller('trips')
export class SeatmapController {
  constructor(private readonly seatmap: SeatmapService) {}

  @Get(':id/seatmap')
  @StaffOrCustomerAuth()
  @ResponseMessage('Seat map retrieved successfully')
  get(
    @Param('id', { schema: idPathSchema }) id: number,
    @Query({ schema: seatmapQuerySchema }) query: SeatmapQuery,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.seatmap.seatmap(user, id, query, tenantId);
  }
}
