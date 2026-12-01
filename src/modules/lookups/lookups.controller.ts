import { Controller, Get, Query } from '@nestjs/common';
import { ResponseMessage } from '../../common/decorators/response-message.decorator.js';
import { lookupQuerySchema, type LookupQueryType } from './dto/lookup.dto.js';
import { LookupsService } from './lookups.service.js';

@Controller('lookups')
export class LookupsController {
  constructor(private readonly lookupsService: LookupsService) {}

  /** GET /lookups?ids=1,2 — active values of each lookup group, by group id. */
  @Get()
  @ResponseMessage('Lookups retrieved successfully')
  async getLookups(
    @Query({ schema: lookupQuerySchema }) query: LookupQueryType,
  ) {
    return this.lookupsService.getValues(query);
  }
}
