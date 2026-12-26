import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CustomersIntegrationModule } from '../customers-integration/customers-integration.module.js';
import { OperationsAllocationModule } from '../operations-allocation/operations-allocation.module.js';
import {
  MarketplaceController,
  MyBookingsController,
} from './marketplace.controller.js';
import { MarketplaceService } from './marketplace.service.js';
import { MyBookingsService } from './my-bookings.service.js';
import { BookingMoneyModule } from '../booking-money/booking-money.module.js';

/** The public marketplace: search across operators and a person's own trips. */
@Module({
  imports: [
    DatabaseModule,
    CustomersIntegrationModule,
    OperationsAllocationModule,
    BookingMoneyModule,
  ],
  controllers: [MarketplaceController, MyBookingsController],
  providers: [MarketplaceService, MyBookingsService],
})
export class MarketplaceModule {}
