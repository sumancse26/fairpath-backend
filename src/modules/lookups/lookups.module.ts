import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { LookupsService } from './lookups.service.js';
import { LookupsController } from './lookups.controller.js';

@Module({
  imports: [DatabaseModule],
  providers: [LookupsService],
  controllers: [LookupsController],
})
export class LookupsModule {}
