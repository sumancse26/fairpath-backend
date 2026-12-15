import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  createOfferingSchema,
  offeringListQuerySchema,
  type CreateOfferingDto,
  type OfferingListQuery,
} from '../dto/catalog.dto.js';
import { OfferingsService } from './offerings.service.js';

@Controller('offerings')
export class OfferingsController {
  constructor(private readonly offerings: OfferingsService) {}

  @Get()
  @ResponseMessage('Offerings retrieved successfully')
  list(
    @Query({ schema: offeringListQuerySchema }) query: OfferingListQuery,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.offerings.list(user, query, tenantId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Offering created successfully')
  create(
    @Body({ schema: createOfferingSchema }) dto: CreateOfferingDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.offerings.create(user, dto, tenantId);
  }
}
