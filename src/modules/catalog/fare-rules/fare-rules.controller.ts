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
  createFareRuleSchema,
  fareRuleListQuerySchema,
  type CreateFareRuleDto,
  type FareRuleListQuery,
} from '../dto/catalog.dto.js';
import { FareRulesService } from './fare-rules.service.js';

@Controller('fare-rules')
export class FareRulesController {
  constructor(private readonly fareRules: FareRulesService) {}

  @Get()
  @ResponseMessage('Fare rules retrieved successfully')
  list(
    @Query({ schema: fareRuleListQuerySchema }) query: FareRuleListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.fareRules.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Fare rule saved successfully')
  create(
    @Body({ schema: createFareRuleSchema }) dto: CreateFareRuleDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.fareRules.create(user, dto, tenantId);
  }
}
