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
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createResourceSchema,
  resourceListQuerySchema,
  type CreateResourceDto,
  type ResourceListQuery,
} from '../dto/catalog.dto.js';
import { ResourcesService } from './resources.service.js';

@Controller('resources')
export class ResourcesController {
  constructor(private readonly resources: ResourcesService) {}

  @Get()
  @ResponseMessage('Resources retrieved successfully')
  list(
    @Query({ schema: resourceListQuerySchema }) query: ResourceListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.resources.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Resource registered successfully')
  create(
    @Body({ schema: createResourceSchema }) dto: CreateResourceDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
    @TenantScope() tenantId?: string,
  ) {
    if (dto.id != null) {
      res.status(HttpStatus.OK);
      res.locals.responseMessage = 'Resource updated successfully';
    }
    return this.resources.create(user, dto, tenantId);
  }
}
