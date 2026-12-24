import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupResolver } from '../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../customers-integration/common/tenant-access.service.js';
import { RegistryAccessService } from '../registries-rules/common/registry-access.service.js';
import { CrewAccessService } from './common/crew-access.service.js';
import { CrewDocumentsController } from './documents/crew-documents.controller.js';
import { CrewDocumentsService } from './documents/crew-documents.service.js';
import { CrewLeavesController } from './leaves/crew-leaves.controller.js';
import { CrewLeavesService } from './leaves/crew-leaves.service.js';
import { CrewMembersController } from './members/crew-members.controller.js';
import { CrewMembersService } from './members/crew-members.service.js';
import { TripCrewController } from './roster/trip-crew.controller.js';
import { TripCrewService } from './roster/trip-crew.service.js';

/**
 * Cluster H: crew records, statutory documents, leave and trip duty rosters.
 * Staff only (`crew.read` to view, `crew.manage` to change,
 * `crew.leave.approve` to approve or reject leave).
 */
@Module({
  imports: [DatabaseModule],
  controllers: [
    CrewMembersController,
    CrewDocumentsController,
    CrewLeavesController,
    TripCrewController,
  ],
  providers: [
    LookupResolver,
    TenantAccessService,
    RegistryAccessService,
    CrewAccessService,
    CrewMembersService,
    CrewDocumentsService,
    CrewLeavesService,
    TripCrewService,
  ],
})
export class CrewManagementModule {}
