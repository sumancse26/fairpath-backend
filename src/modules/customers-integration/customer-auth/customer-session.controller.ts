import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { CustomerAuth } from './customer-auth.decorator.js';
import { CustomerAuthService } from './customer-auth.service.js';

@Controller('customer')
export class CustomerSessionController {
  constructor(private readonly customerAuth: CustomerAuthService) {}

  @Post('logout')
  @CustomerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logged out successfully')
  async logout(@Headers('authorization') authorization = '') {
    await this.customerAuth.logout(authorization.replace(/^Bearer\s+/i, ''));
  }
}
