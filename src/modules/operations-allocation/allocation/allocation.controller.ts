import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  allocationEventListQuerySchema,
  allocationRuleListQuerySchema,
  moveUnitsSchema,
  saveAllocationRuleSchema,
  type AllocationEventListQuery,
  type AllocationRuleListQuery,
  type MoveUnitsDto,
  type SaveAllocationRuleDto,
} from '../dto/operations.dto.js';
import { AllocationService } from './allocation.service.js';

@Controller('allocation')
export class AllocationController {
  constructor(private readonly allocation: AllocationService) {}

  @Post('move-units')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Seats moved successfully')
  moveUnits(
    @Body({ schema: moveUnitsSchema }) dto: MoveUnitsDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.allocation.moveUnits(user, dto, tenantId);
  }

  @Get('rules')
  @ResponseMessage('Allocation rules retrieved successfully')
  listRules(
    @Query({ schema: allocationRuleListQuerySchema })
    query: AllocationRuleListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.allocation.listRules(user, query, tenantId);
  }

  /** Creates a rule, or updates the rule whose `id` is sent. */
  @Post('rules')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Allocation rule created successfully')
  saveRule(
    @Body({ schema: saveAllocationRuleSchema }) dto: SaveAllocationRuleDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
    @TenantScope() tenantId?: string,
  ) {
    if (dto.id != null) {
      res.status(HttpStatus.OK);
      res.locals.responseMessage = 'Allocation rule updated successfully';
    }
    return this.allocation.saveRule(user, dto, tenantId);
  }

  @Get('events')
  @ResponseMessage('Allocation events retrieved successfully')
  listEvents(
    @Query({ schema: allocationEventListQuerySchema })
    query: AllocationEventListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.allocation.listEvents(user, query, tenantId);
  }
}
