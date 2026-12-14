import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createRuleSchema,
  ruleListQuerySchema,
  type CreateRuleDto,
  type RuleListQuery,
} from '../dto/rule.dto.js';
import { RulesService } from './rules.service.js';

@Controller('rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @ResponseMessage('Rules retrieved successfully')
  list(
    @Query({ schema: ruleListQuerySchema }) query: RuleListQuery,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.rules.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Rule saved successfully')
  create(
    @Body({ schema: createRuleSchema }) dto: CreateRuleDto,
    @CurrentUser() user: AuthUser,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.rules.create(user, dto, tenantId);
  }
}
