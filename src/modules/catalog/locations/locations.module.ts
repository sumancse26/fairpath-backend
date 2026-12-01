import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { LocationsService } from './locations.service.js';
import { LocationsController } from './locations.controller.js';

@Module({
  imports: [DatabaseModule],
  providers: [LocationsService],
  controllers: [LocationsController],
})
export class LocationsModule {}
