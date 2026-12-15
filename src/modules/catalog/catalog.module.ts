import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { AncillariesController } from './ancillaries/ancillaries.controller.js';
import { AncillariesService } from './ancillaries/ancillaries.service.js';
import { CatalogAccessService } from './common/catalog-access.service.js';
import { FareRulesController } from './fare-rules/fare-rules.controller.js';
import { FareRulesService } from './fare-rules/fare-rules.service.js';
import { LayoutTemplatesController } from './layout-templates/layout-templates.controller.js';
import { LayoutTemplatesService } from './layout-templates/layout-templates.service.js';
import { OfferingsController } from './offerings/offerings.controller.js';
import { OfferingsService } from './offerings/offerings.service.js';
import { ResourcesController } from './resources/resources.controller.js';
import { ResourcesService } from './resources/resources.service.js';
import { SchedulesController } from './schedules/schedules.controller.js';
import { SchedulesService } from './schedules/schedules.service.js';
import { ServiceLinesController } from './service-lines/service-lines.controller.js';
import { ServiceLinesService } from './service-lines/service-lines.service.js';

/**
 * Cluster D: catalog (offerings, seat layouts, fleet, routes, schedules,
 * fares, ancillaries). Locations live in `LocationsModule`.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [
    OfferingsController,
    LayoutTemplatesController,
    ResourcesController,
    ServiceLinesController,
    SchedulesController,
    FareRulesController,
    AncillariesController,
  ],
  providers: [
    LookupResolver,
    TenantAccessService,
    RegistryAccessService,
    CatalogAccessService,
    OfferingsService,
    LayoutTemplatesService,
    ResourcesService,
    ServiceLinesService,
    SchedulesService,
    FareRulesService,
    AncillariesService,
  ],
})
export class CatalogModule {}
