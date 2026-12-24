import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { FeatureAccessController } from './feature-access.controller.js';
import { FeatureAccessService } from './feature-access.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [FeatureAccessService],
  controllers: [FeatureAccessController],
})
export class FeatureAccessModule {}
