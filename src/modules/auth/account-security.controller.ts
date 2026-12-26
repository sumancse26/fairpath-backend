import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../common/decorators/response-message.decorator.js';
import { AccountSecurityService } from './account-security.service.js';
import {
  changePasswordSchema,
  confirmMfaSchema,
  disableMfaSchema,
  setupMfaSchema,
  type ChangePasswordDto,
  type ConfirmMfaDto,
  type DisableMfaDto,
  type SetupMfaDto,
} from './dto/account-security.dto.js';
import type { AuthUser } from './types/auth.types.js';

/** Each of these checks a secret, so guessing is rate limited. */
const SECRET_CHECK_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AccountSecurityController {
  constructor(private readonly security: AccountSecurityService) {}

  @Throttle(SECRET_CHECK_LIMIT)
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password changed. Please sign in again')
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body({ schema: changePasswordSchema }) dto: ChangePasswordDto,
  ) {
    await this.security.changePassword(
      user.id,
      dto.current_password,
      dto.new_password,
    );
  }

  @Get('mfa')
  @ResponseMessage('Two-step verification status retrieved')
  status(@CurrentUser() user: AuthUser) {
    return this.security.mfaStatus(user.id);
  }

  @Throttle(SECRET_CHECK_LIMIT)
  @Post('mfa/setup')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Scan the code with your authenticator app')
  setup(
    @CurrentUser() user: AuthUser,
    @Body({ schema: setupMfaSchema }) dto: SetupMfaDto,
  ) {
    return this.security.setupMfa(user.id, dto.password);
  }

  @Throttle(SECRET_CHECK_LIMIT)
  @Post('mfa/confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step verification is on')
  async confirm(
    @CurrentUser() user: AuthUser,
    @Body({ schema: confirmMfaSchema }) dto: ConfirmMfaDto,
  ) {
    await this.security.confirmMfa(user.id, dto.code);
  }

  @Throttle(SECRET_CHECK_LIMIT)
  @Post('mfa/disable')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step verification is off')
  async disable(
    @CurrentUser() user: AuthUser,
    @Body({ schema: disableMfaSchema }) dto: DisableMfaDto,
  ) {
    await this.security.disableMfa(user.id, dto.password, dto.code);
  }
}
