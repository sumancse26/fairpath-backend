import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { SupplierConnectionsController } from './connections/supplier-connections.controller.js';
import { SupplierConnectionsService } from './connections/supplier-connections.service.js';
import { ExternalMappingsController } from './mappings/external-mappings.controller.js';
import { ExternalMappingsService } from './mappings/external-mappings.service.js';

/**
 * Cluster G: third-party CRS/GDS supplier connections and the external-code
 * mappings that go with them. Staff only (permission `supplier.manage`).
 */
@Module({
  imports: [DatabaseModule],
  controllers: [SupplierConnectionsController, ExternalMappingsController],
  providers: [
    LookupResolver,
    TenantAccessService,
    RegistryAccessService,
    SupplierConnectionsService,
    ExternalMappingsService,
  ],
})
export class SupplierIntegrationModule {}
