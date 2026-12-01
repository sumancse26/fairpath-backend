import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  locationListQuerySchema,
  type LocationListQueryType,
} from '../dto/location.dto.js';
import { LocationsService } from './locations.service.js';

@Controller('locations')
export class LocationsController {
  constructor(private readonly locationsService: LocationsService) {}

  @Get()
  @ResponseMessage('Locations retrieved successfully')
  async getLocations(
    @Query({ schema: locationListQuerySchema }) query: LocationListQueryType,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.locationsService.getLocations(query, user);
  }
}
