import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { OwnFrontendGuard } from '../../../common/guards/own-frontend.guard.js';
import type { CustomerPrincipal } from './customer-auth.constants.js';
import { CustomerAuth } from './customer-auth.decorator.js';
import { CustomerAuthService } from './customer-auth.service.js';

const switchSchema = z.object({ tenant_id: z.number().int().positive() });
const bearer = (header: string) => header.replace(/^Bearer\s+/i, '');

@CustomerAuth()
@Controller('customer')
export class CustomerSessionController {
  constructor(private readonly customerAuth: CustomerAuthService) {}

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logged out successfully')
  async logout(@Headers('authorization') authorization = '') {
    await this.customerAuth.logout(bearer(authorization));
  }

  /** Only our marketplace: see `OwnFrontendGuard`. */
  @Post('session/switch')
  @UseGuards(OwnFrontendGuard)
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Operator changed')
  switchTenant(
    @CurrentUser() customer: CustomerPrincipal,
    @Headers('authorization') authorization: string,
    @Body({ schema: switchSchema }) dto: z.infer<typeof switchSchema>,
  ) {
    return this.customerAuth.switchTenant(
      customer,
      bearer(authorization),
      dto.tenant_id,
    );
  }
}
