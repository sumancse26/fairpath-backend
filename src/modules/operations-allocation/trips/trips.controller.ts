import {
  Body,
  Controller,
  Get,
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
  StaffAuth,
  StaffOrCustomerAuth,
} from '../../customers-integration/customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import {
  generateTripsSchema,
  idPathSchema,
  tripChangesQuerySchema,
  tripDelaySchema,
  tripListQuerySchema,
  tripSearchQuerySchema,
  tripStatusSchema,
  type GenerateTripsDto,
  type TripChangesQuery,
  type TripDelayDto,
  type TripListQuery,
  type TripSearchQuery,
  type TripStatusDto,
} from '../dto/operations.dto.js';
import { TripsService } from './trips.service.js';

/** Customers may search trips and read seat maps; everything else is staff-only. */
@CustomerAuth()
@Controller('trips')
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Get('search')
  @StaffOrCustomerAuth()
  @ResponseMessage('Trips retrieved successfully')
  search(
    @Query({ schema: tripSearchQuerySchema }) query: TripSearchQuery,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.search(user, query, tenantId);
  }

  @Get()
  @StaffAuth()
  @ResponseMessage('Trips retrieved successfully')
  list(
    @Query({ schema: tripListQuerySchema }) query: TripListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.list(user, query, tenantId);
  }

  @Post('generate')
  @StaffAuth()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Trips generated successfully')
  generate(
    @Body({ schema: generateTripsSchema }) dto: GenerateTripsDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.generate(user, dto, tenantId);
  }

  @Get(':id')
  @StaffAuth()
  @ResponseMessage('Trip retrieved successfully')
  get(
    @Param('id', { schema: idPathSchema }) id: number,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.get(user, id, tenantId);
  }

  @Get(':id/changes')
  @StaffAuth()
  @ResponseMessage('Trip changes retrieved successfully')
  changes(
    @Param('id', { schema: idPathSchema }) id: number,
    @Query({ schema: tripChangesQuerySchema }) query: TripChangesQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.changes(user, id, query, tenantId);
  }

  @Post(':id/status')
  @StaffAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Trip status updated successfully')
  changeStatus(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: tripStatusSchema }) dto: TripStatusDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.changeStatus(user, id, dto, tenantId);
  }

  @Post(':id/delay')
  @StaffAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Trip delay recorded successfully')
  delay(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: tripDelaySchema }) dto: TripDelayDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.trips.delay(user, id, dto, tenantId);
  }
}
