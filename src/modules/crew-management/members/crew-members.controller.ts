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
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import {
  createCrewSchema,
  crewListQuerySchema,
  type CreateCrewDto,
  type CrewListQuery,
} from '../dto/crew.dto.js';
import { CrewMembersService } from './crew-members.service.js';

@Controller('crew-members')
export class CrewMembersController {
  constructor(private readonly crew: CrewMembersService) {}

  @Get()
  @ResponseMessage('Crew members retrieved successfully')
  list(
    @Query({ schema: crewListQuerySchema }) query: CrewListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.crew.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Crew member registered successfully')
  create(
    @Body({ schema: createCrewSchema }) dto: CreateCrewDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.crew.create(user, dto, tenantId);
  }
}
