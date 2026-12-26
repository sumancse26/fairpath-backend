import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../common/decorators/response-message.decorator.js';
import { OwnFrontendGuard } from '../../common/guards/own-frontend.guard.js';
import { CustomerAuth } from '../customers-integration/customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../customers-integration/customer-auth/customer-auth.constants.js';
import {
  bookingRefSchema,
  marketplaceSearchSchema,
  type MarketplaceSearchQuery,
} from './marketplace.dto.js';
import { MarketplaceService } from './marketplace.service.js';
import { MyBookingsService } from './my-bookings.service.js';

const BROWSE_LIMIT = { default: { limit: 120, ttl: 60_000 } };

/** Browsing needs no account. */
@Public()
@Throttle(BROWSE_LIMIT)
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly marketplace: MarketplaceService) {}

  @Get('locations')
  @ResponseMessage('Locations retrieved')
  locations() {
    return this.marketplace.locations();
  }

  @Get('booking-options')
  @ResponseMessage('Booking options retrieved')
  bookingOptions() {
    return this.marketplace.bookingOptions();
  }

  @Get('trips/search')
  @ResponseMessage('Trips retrieved')
  search(
    @Query({ schema: marketplaceSearchSchema }) query: MarketplaceSearchQuery,
  ) {
    return this.marketplace.search(query);
  }

  @Get('trips/:id')
  @ResponseMessage('Trip retrieved')
  trip(@Param('id', ParseIntPipe) id: number) {
    return this.marketplace.trip(id);
  }
}

@CustomerAuth()
@UseGuards(OwnFrontendGuard)
@Controller('customer/bookings')
export class MyBookingsController {
  constructor(private readonly bookings: MyBookingsService) {}

  @Get()
  @ResponseMessage('Bookings retrieved')
  list(@CurrentUser() customer: CustomerPrincipal) {
    return this.bookings.list(customer.identityId);
  }

  @Get(':ref')
  @ResponseMessage('Booking retrieved')
  get(
    @CurrentUser() customer: CustomerPrincipal,
    @Param('ref', { schema: bookingRefSchema }) ref: string,
  ) {
    return this.bookings.get(customer.identityId, ref);
  }
}
