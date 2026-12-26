import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CatalogAccessService } from '../catalog/common/catalog-access.service.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { AllocationController } from './allocation/allocation.controller.js';
import { AllocationService } from './allocation/allocation.service.js';
import { OperationsAccessService } from './common/operations-access.service.js';
import { HoldsController } from './holds/holds.controller.js';
import { HoldsService } from './holds/holds.service.js';
import { SeatmapController } from './seatmap/seatmap.controller.js';
import { SeatmapService } from './seatmap/seatmap.service.js';
import { SwapController } from './swap/swap.controller.js';
import { SwapService } from './swap/swap.service.js';
import { TripSupportService } from './trips/trip-support.service.js';
import { TripsController } from './trips/trips.controller.js';
import { TripsService } from './trips/trips.service.js';

/**
 * Cluster E: operations and allocation (trips, seat inventory, atomic holds,
 * pool allocation and emergency vehicle swaps).
 */
@Module({
  imports: [DatabaseModule],
  controllers: [
    TripsController,
    SeatmapController,
    SwapController,
    HoldsController,
    AllocationController,
  ],
  providers: [
    LookupResolver,
    TenantAccessService,
    RegistryAccessService,
    CatalogAccessService,
    OperationsAccessService,
    TripSupportService,
    TripsService,
    SeatmapService,
    SwapService,
    HoldsService,
    AllocationService,
  ],
  exports: [OperationsAccessService, TripSupportService],
})
export class OperationsAllocationModule {}
