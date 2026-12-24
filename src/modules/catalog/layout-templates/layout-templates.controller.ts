import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createLayoutSchema,
  layoutTargetId,
  idPathSchema,
  layoutListQuerySchema,
  type CreateLayoutDto,
  type LayoutListQuery,
} from '../dto/catalog.dto.js';
import { LayoutTemplatesService } from './layout-templates.service.js';

@Controller('layout-templates')
export class LayoutTemplatesController {
  constructor(private readonly layouts: LayoutTemplatesService) {}

  @Get()
  @ResponseMessage('Layout templates retrieved successfully')
  list(
    @Query({ schema: layoutListQuerySchema }) query: LayoutListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.layouts.list(user, query, tenantId);
  }

  @Get(':id')
  @ResponseMessage('Layout template retrieved successfully')
  get(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.layouts.get(user, id, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Layout template created as DRAFT')
  create(
    @Body({ schema: createLayoutSchema }) dto: CreateLayoutDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
    @TenantScope() tenantId?: string,
  ) {
    if (layoutTargetId(dto) !== null) {
      res.status(HttpStatus.OK);
      res.locals.responseMessage = 'Layout template updated successfully';
    }
    return this.layouts.create(user, dto, tenantId);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Layout template published successfully')
  async publish(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
    @TenantScope() tenantId?: string,
  ) {
    const result = await this.layouts.publish(user, id, tenantId);
    if ('approval_status' in result) {
      res.locals.responseMessage =
        'Publish request sent for approval; the layout template stays DRAFT until it is approved';
    }
    return result;
  }
}
