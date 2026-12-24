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
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import {
  createLeaveSchema,
  idPathSchema,
  leaveListQuerySchema,
  type CreateLeaveDto,
  type LeaveListQuery,
} from '../dto/crew.dto.js';
import { CrewLeavesService } from './crew-leaves.service.js';

@Controller('crew-members/:id/leaves')
export class CrewLeavesController {
  constructor(private readonly leaves: CrewLeavesService) {}

  @Get()
  @ResponseMessage('Crew leaves retrieved successfully')
  list(
    @Param('id', { schema: idPathSchema }) id: number,
    @Query({ schema: leaveListQuerySchema }) query: LeaveListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.leaves.list(user, id, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Crew leave submitted successfully')
  create(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: createLeaveSchema }) dto: CreateLeaveDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.leaves.create(user, id, dto, tenantId);
  }

  @Post(':leaveId/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Leave approved')
  approve(
    @Param('id', { schema: idPathSchema }) id: number,
    @Param('leaveId', { schema: idPathSchema }) leaveId: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.leaves.decide(user, id, leaveId, 'APPROVED', tenantId);
  }

  @Post(':leaveId/reject')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Leave rejected')
  reject(
    @Param('id', { schema: idPathSchema }) id: number,
    @Param('leaveId', { schema: idPathSchema }) leaveId: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.leaves.decide(user, id, leaveId, 'REJECTED', tenantId);
  }
}
