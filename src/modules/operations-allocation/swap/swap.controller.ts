import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  idPathSchema,
  swapResourceSchema,
  type SwapResourceDto,
} from '../dto/operations.dto.js';
import { SwapService } from './swap.service.js';

/** Emergency vehicle swap (staff only). */
@Controller('trips')
export class SwapController {
  constructor(private readonly swap: SwapService) {}

  @Post(':id/swap-resource')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Trip resource swapped successfully')
  swapResource(
    @Param('id', { schema: idPathSchema }) id: number,
    @Body({ schema: swapResourceSchema }) dto: SwapResourceDto,
    @CurrentUser() user: AuthUser,
    @TenantScope() tenantId?: string,
  ) {
    return this.swap.swapResource(user, id, dto, tenantId);
  }
}
