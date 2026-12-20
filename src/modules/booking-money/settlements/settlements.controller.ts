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
  generateSettlementSchema,
  idPathSchema,
  settlementListQuerySchema,
  type GenerateSettlementDto,
  type SettlementListQuery,
} from '../dto/booking.dto.js';
import { SettlementsService } from './settlements.service.js';

@Controller('settlements')
export class SettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  @Get()
  @ResponseMessage('Settlements retrieved successfully')
  list(
    @Query({ schema: settlementListQuerySchema }) query: SettlementListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.settlements.list(user, query, tenantId);
  }

  /** Platform finance drafts a cycle for the tenant in the `tenant_id` cookie. */
  @Post('generate')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Settlement drafted successfully')
  generate(
    @Body({ schema: generateSettlementSchema }) dto: GenerateSettlementDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.settlements.generate(user, dto, tenantId);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Settlement approved successfully')
  approve(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.settlements.approve(user, id);
  }
}
