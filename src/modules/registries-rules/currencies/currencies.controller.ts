import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import {
  currencyListQuerySchema,
  type CurrencyListQuery,
} from '../dto/registry.dto.js';
import { CurrenciesService } from './currencies.service.js';

@Controller('currencies')
export class CurrenciesController {
  constructor(
    private readonly currencies: CurrenciesService,
    private readonly access: RegistryAccessService,
  ) {}

  @Get()
  @ResponseMessage('Currencies retrieved successfully')
  list(
    @Query({ schema: currencyListQuerySchema }) query: CurrencyListQuery,
    @CurrentUser() user: AuthUser,
  ) {
    this.access.requireUser(user);
    return this.currencies.list(query);
  }
}
