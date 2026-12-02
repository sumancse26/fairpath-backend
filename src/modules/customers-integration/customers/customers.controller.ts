import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { CustomerAuth } from '../customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../customer-auth/customer-auth.constants.js';
import {
  createSavedTravelerSchema,
  pageQuerySchema,
  updateProfileSchema,
  type CreateSavedTravelerDto,
  type PageQuery,
  type UpdateProfileDto,
} from '../dto/customer.dto.js';
import { CustomersService } from './customers.service.js';

@CustomerAuth()
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get('me')
  @ResponseMessage('Customer profile retrieved successfully')
  getMe(@CurrentUser() customer: CustomerPrincipal) {
    return this.customers.getProfile(customer);
  }

  @Put('me')
  @ResponseMessage('Customer profile updated successfully')
  updateMe(
    @Body({ schema: updateProfileSchema }) dto: UpdateProfileDto,
    @CurrentUser() customer: CustomerPrincipal,
  ) {
    return this.customers.updateProfile(customer, dto);
  }

  @Get('saved-travelers')
  @ResponseMessage('Saved travelers retrieved successfully')
  listSavedTravelers(
    @Query({ schema: pageQuerySchema }) query: PageQuery,
    @CurrentUser() customer: CustomerPrincipal,
  ) {
    return this.customers.listSavedTravelers(customer, query);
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
