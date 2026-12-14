import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { RegistryAccessService } from './common/registry-access.service.js';
import { AttributeDefinitionsController } from './attribute-definitions/attribute-definitions.controller.js';
import { AttributeDefinitionsService } from './attribute-definitions/attribute-definitions.service.js';
import { CurrenciesController } from './currencies/currencies.controller.js';
import { CurrenciesService } from './currencies/currencies.service.js';
import { ExchangeRatesController } from './exchange-rates/exchange-rates.controller.js';
import { ExchangeRatesService } from './exchange-rates/exchange-rates.service.js';
import { ProductTypesController } from './product-types/product-types.controller.js';
import { ProductTypesService } from './product-types/product-types.service.js';
import { RulesController } from './rules/rules.controller.js';
import { RulesService } from './rules/rules.service.js';

/** Cluster C: registries (product types, lookups, attributes, currencies) and rules. */
@Module({
  imports: [DatabaseModule],
  controllers: [
    ProductTypesController,
    AttributeDefinitionsController,
    RulesController,
    CurrenciesController,
    ExchangeRatesController,
  ],
  providers: [
    RegistryAccessService,
    LookupResolver,
    TenantAccessService,
    ProductTypesService,
    AttributeDefinitionsService,
    RulesService,
    CurrenciesService,
    ExchangeRatesService,
  ],
})
export class RegistriesRulesModule {}
