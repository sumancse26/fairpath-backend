import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import {
  exchangeRateListQuerySchema,
  type ExchangeRateListQuery,
} from '../dto/registry.dto.js';
import { ExchangeRatesService } from './exchange-rates.service.js';

@Controller('exchange-rates')
export class ExchangeRatesController {
  constructor(
    private readonly rates: ExchangeRatesService,
    private readonly access: RegistryAccessService,
  ) {}

  @Get()
  @ResponseMessage('Exchange rates retrieved successfully')
  list(
    @Query({ schema: exchangeRateListQuerySchema }) query: ExchangeRateListQuery,
    @CurrentUser() user: AuthUser,
  ) {
    this.access.requireUser(user);
    return this.rates.list(query);
  }
}
