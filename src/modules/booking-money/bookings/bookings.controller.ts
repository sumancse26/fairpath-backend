import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  CustomerAuth,
  StaffOrCustomerAuth,
} from '../../customers-integration/customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import {
  bookingListQuerySchema,
  cancelBookingSchema,
  createBookingSchema,
  idPathSchema,
  type BookingListQuery,
  type CancelBookingDto,
  type CreateBookingDto,
} from '../dto/booking.dto.js';
import { BookingCancelService } from './booking-cancel.service.js';
import { BookingsService } from './bookings.service.js';

/** Customers book their own holds; staff (booking.read / booking.create) act for the counter. */
@CustomerAuth()
@Controller('bookings')
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly cancellation: BookingCancelService,
  ) {}

  @Get()
  @StaffOrCustomerAuth()
  @ResponseMessage('Bookings retrieved successfully')
  list(
    @Query({ schema: bookingListQuerySchema }) query: BookingListQuery,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.bookings.list(user, query, tenantId);
  }

  @Get(':id')
  @StaffOrCustomerAuth()
  @ResponseMessage('Booking retrieved successfully')
  get(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.bookings.get(user, id, tenantId);
  }

  @Post()
  @StaffOrCustomerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Booking created successfully')
  create(
    @Body({ schema: createBookingSchema }) dto: CreateBookingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.bookings.create(user, dto, idempotencyKey, tenantId);
  }
  @Post(':id/cancel')
  @StaffOrCustomerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Booking cancelled successfully')
  cancel(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: cancelBookingSchema }) dto: CancelBookingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.cancellation.cancel(user, id, dto, idempotencyKey, tenantId);
  }
}
