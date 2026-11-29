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
import { Cookie } from '../../../common/decorators/cookie.decorator.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  approvalRequestListQuerySchema,
  createApprovalRequestSchema,
  rejectApprovalRequestSchema,
  type ApprovalRequestListQueryType,
  type CreateApprovalRequestType,
  type RejectApprovalRequestType,
} from '../dto/approval-request.dto.js';
import { ApprovalRequestsService } from './approval-requests.service.js';

@Controller('approval-requests')
export class ApprovalRequestsController {
  constructor(private readonly service: ApprovalRequestsService) {}

  @Get()
  @ResponseMessage('Approval requests retrieved successfully')
  async list(
    @Query({ schema: approvalRequestListQuerySchema })
    query: ApprovalRequestListQueryType,
    @Cookie('tenant_id') cookieTenantId?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.service.list(query, cookieTenantId, user);
  }

  @Get('checkers')
  @ResponseMessage('Eligible checkers retrieved successfully')
  async listCheckers(
    @Cookie('tenant_id') cookieTenantId?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.service.listCheckers(cookieTenantId, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Approval request submitted successfully')
  async create(
    @Body({ schema: createApprovalRequestSchema })
    payload: CreateApprovalRequestType,
    @Cookie('tenant_id') cookieTenantId?: string,
    @Cookie('role_id') cookieRoleId?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.service.create(payload, cookieTenantId, cookieRoleId, user);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Approval request approved')
  async approve(
    @Param('id') id: string,
    @Cookie('tenant_id') cookieTenantId?: string,
    @Cookie('role_id') cookieRoleId?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.service.decide(
      id,
      'APPROVED',
      undefined,
      cookieTenantId,
      cookieRoleId,
      user,
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Approval request rejected')
  async reject(
    @Param('id') id: string,
    @Body({ schema: rejectApprovalRequestSchema })
    payload: RejectApprovalRequestType,
    @Cookie('tenant_id') cookieTenantId?: string,
    @Cookie('role_id') cookieRoleId?: string,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.service.decide(
      id,
      'REJECTED',
      payload.reason,
      cookieTenantId,
      cookieRoleId,
      user,
    );
  }
}
