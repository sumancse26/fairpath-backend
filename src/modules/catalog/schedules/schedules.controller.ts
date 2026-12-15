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
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createScheduleSchema,
  scheduleListQuerySchema,
  type CreateScheduleDto,
  type ScheduleListQuery,
} from '../dto/catalog.dto.js';
import { SchedulesService } from './schedules.service.js';

@Controller('schedules')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  @ResponseMessage('Schedules retrieved successfully')
  list(
    @Query({ schema: scheduleListQuerySchema }) query: ScheduleListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.schedules.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Schedule created successfully')
  create(
    @Body({ schema: createScheduleSchema }) dto: CreateScheduleDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.schedules.create(user, dto, tenantId);
  }
}
