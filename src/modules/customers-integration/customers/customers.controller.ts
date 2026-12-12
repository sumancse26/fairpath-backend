import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { TenantAccessService } from '../common/tenant-access.service.js';
import { parseIdHeader } from '../common/id.js';
import {
  CustomerAuth,
  StaffOrCustomerAuth,
} from '../customer-auth/customer-auth.decorator.js';
import {
  isCustomerPrincipal,
  type CustomerPrincipal,
} from '../customer-auth/customer-auth.constants.js';
import {
  createSavedTravelerSchema,
  pageQuerySchema,
  staffProfileQuerySchema,
  staffSavedTravelersQuerySchema,
  updateProfileSchema,
  type CreateSavedTravelerDto,
  type PageQuery,
  type StaffProfileQuery,
  type StaffSavedTravelersQuery,
  type UpdateProfileDto,
} from '../dto/customer.dto.js';
import { CustomersService } from './customers.service.js';

@CustomerAuth()
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly access: TenantAccessService,
  ) {}

  /**
   * Staff (`customer.read`): profiles of their tenant, or every tenant for a
   * super admin without `X-Tenant-ID`. A customer gets a list of just their own.
   */
  @Get()
  @StaffOrCustomerAuth()
  @ResponseMessage('Customer profiles retrieved successfully')
  async listProfiles(
    @Query({ schema: pageQuerySchema }) query: PageQuery,
    @CurrentUser() user: CustomerPrincipal | AuthUser,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    if (isCustomerPrincipal(user)) {
      return this.customers.pageProfiles(
        { tenantId: user.tenantId, id: user.profileId },
        query,
      );
    }
    const tenantId = await this.access.resolve(
      user,
      'customer.read',
      tenantHeader,
      false,
    );
    return this.customers.pageProfiles(
      tenantId !== undefined ? { tenantId } : {},
      query,
    );
  }

  /** A customer reads their own profile; staff (`customer.read`) name one with `?profile_id=`. */
  @Get('me')
  @StaffOrCustomerAuth()
  @ResponseMessage('Customer profile retrieved successfully')
  async getMe(
    @Query({ schema: staffProfileQuerySchema }) query: StaffProfileQuery,
    @CurrentUser() user: CustomerPrincipal | AuthUser,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const customer = await this.actingProfile(
      user,
      'customer.read',
      query,
      tenantHeader,
    );
    return this.customers.getProfile(customer);
  }

  /** A customer edits their own profile; staff (`customer.manage`) name one with `?profile_id=`. */
  @Put('me')
  @StaffOrCustomerAuth()
  @ResponseMessage('Customer profile updated successfully')
  async updateMe(
    @Body({ schema: updateProfileSchema }) dto: UpdateProfileDto,
    @Query({ schema: staffProfileQuerySchema }) query: StaffProfileQuery,
    @CurrentUser() user: CustomerPrincipal | AuthUser,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const customer = await this.actingProfile(
      user,
      'customer.manage',
      query,
      tenantHeader,
    );
    return this.customers.updateProfile(customer, dto);
  }

  /** The profile a request acts on: the customer's own, or the one staff named. */
  private async actingProfile(
    user: CustomerPrincipal | AuthUser,
    permission: string,
    query: StaffProfileQuery,
    tenantHeader?: string,
  ): Promise<CustomerPrincipal> {
    if (isCustomerPrincipal(user)) {
      return user;
    }
    if (!query.profile_id) {
      throw new BadRequestException('profile_id is required for staff');
    }
    const tenantId = await this.access.resolve(
      user,
      permission,
      tenantHeader,
      false,
    );
    return this.customers.principalFor(BigInt(query.profile_id), tenantId);
  }

  /**
   * A customer sees their own list. Staff (`customer.read`) see their tenant's
   * travelers, optionally for one `profile_id`; a platform super admin picks
   * the tenant with `X-Tenant-ID` or sees all.
   */
  @Get('saved-travelers')
  @StaffOrCustomerAuth()
  @ResponseMessage('Saved travelers retrieved successfully')
  async listSavedTravelers(
    @Query({ schema: staffSavedTravelersQuerySchema })
    query: StaffSavedTravelersQuery,
    @CurrentUser() user: CustomerPrincipal | AuthUser,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    if (isCustomerPrincipal(user)) {
      return this.customers.listSavedTravelers(user, query);
    }
    const tenantId = await this.access.resolve(
      user,
      'customer.read',
      tenantHeader,
      false,
    );
    return this.customers.pageSavedTravelers(
      {
        ...(tenantId !== undefined && { tenantId }),
        ...(query.profile_id && { profileId: BigInt(query.profile_id) }),
      },
      query,
    );
  }

  /** Customer: own profile only. Staff: any in scope. Declared after `me` and `saved-travelers` so those keep matching first. */
  @Get(':profileId')
  @StaffOrCustomerAuth()
  @ResponseMessage('Customer profile retrieved successfully')
  async getProfile(
    @Param('profileId') profileId: string,
    @CurrentUser() user: CustomerPrincipal | AuthUser,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const id = parseIdHeader(profileId, 'profileId');
    if (id === undefined) {
      throw new BadRequestException('profileId must be a positive integer');
    }
    if (isCustomerPrincipal(user)) {
      // A customer can only open their own profile; anyone else's is simply not found.
      if (id !== user.profileId) {
        throw new NotFoundException('Customer profile not found');
      }
      return this.customers.getProfile(user);
    }
    const tenantId = await this.access.resolve(
      user,
      'customer.read',
      tenantHeader,
      false,
    );
    return this.customers.getProfileById(id, tenantId);
  }

  @Post('saved-travelers')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Saved traveler created successfully')
  createSavedTraveler(
    @Body({ schema: createSavedTravelerSchema }) dto: CreateSavedTravelerDto,
    @CurrentUser() customer: CustomerPrincipal,
  ) {
    return this.customers.createSavedTraveler(customer, dto);
  }
}
