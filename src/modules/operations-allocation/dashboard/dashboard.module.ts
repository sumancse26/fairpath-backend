import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [TenantAccessService, DashboardService],
  controllers: [DashboardController],
})
export class DashboardModule {}
