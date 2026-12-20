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
  assignCrewSchema,
  idPathSchema,
  replaceCrewSchema,
  rosterListQuerySchema,
  type AssignCrewDto,
  type ReplaceCrewDto,
  type RosterListQuery,
} from '../dto/crew.dto.js';
import { TripCrewService } from './trip-crew.service.js';

@Controller('trips/:id/crew')
export class TripCrewController {
  constructor(private readonly roster: TripCrewService) {}

  @Get()
  @ResponseMessage('Trip crew retrieved successfully')
  list(
    @Param('id', { schema: idPathSchema }) id: number,
    @Query({ schema: rosterListQuerySchema }) query: RosterListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.roster.list(user, id, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Crew assigned successfully')
  assign(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: assignCrewSchema }) dto: AssignCrewDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.roster.assign(user, id, dto, tenantId);
  }

  @Post(':tripCrewId/replace')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Crew replaced successfully')
  replace(
    @Param('id', { schema: idPathSchema }) id: number,
    @Param('tripCrewId', { schema: idPathSchema }) tripCrewId: number,
    @Body({ schema: replaceCrewSchema }) dto: ReplaceCrewDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.roster.replace(user, id, tripCrewId, dto, tenantId);
  }
}
