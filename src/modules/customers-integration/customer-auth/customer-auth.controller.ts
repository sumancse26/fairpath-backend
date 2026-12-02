import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import {
  sendOtpSchema,
  verifyOtpSchema,
  type SendOtpDto,
  type VerifyOtpDto,
} from '../dto/otp.dto.js';
import { CustomerAuthService } from './customer-auth.service.js';

/** Per-IP cap on top of the per-email limits enforced by the service. */
const OTP_SEND_IP_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const OTP_VERIFY_IP_LIMIT = { default: { limit: 20, ttl: 60_000 } };

/**
 * The tenant id from the body (`tenant_id`) or the `X-Tenant-ID` header.
 * Either may be used; if both are sent they must agree.
 */
export function pickTenantId(
  fromBody: string | undefined,
  fromHeader: string | undefined,
): string | undefined {
  const header = fromHeader?.trim() || undefined;
  if (fromBody !== undefined && header !== undefined) {
    // Compare as numbers so "01" and "1" are not reported as a conflict.
    const same = /^\d+$/.test(header) && BigInt(header) === BigInt(fromBody);
    if (!same) {
      throw new BadRequestException(
        'tenant_id in the body does not match the X-Tenant-ID header',
      );
    }
  }
  return fromBody ?? header;
}

@Controller('customer/otp')
export class CustomerAuthController {
  constructor(private readonly customerAuth: CustomerAuthService) {}

  @Public()
  @Throttle(OTP_SEND_IP_LIMIT)
  @Post('send')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('OTP dispatched successfully')
  async sendOtp(
    @Body({ schema: sendOtpSchema }) dto: SendOtpDto,
    @Headers('x-api-key') apiKey?: string,
    @Headers('origin') origin?: string,
    @Headers('host') host?: string,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.customerAuth.sendOtp(dto, {
      apiKey,
      origin,
      host,
      tenantId: pickTenantId(dto.tenant_id, tenantId),
    });
  }

  @Public()
  @Throttle(OTP_VERIFY_IP_LIMIT)
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('OTP verified, session created')
  async verifyOtp(
    @Body({ schema: verifyOtpSchema }) dto: VerifyOtpDto,
    @Headers('x-api-key') apiKey?: string,
    @Headers('origin') origin?: string,
    @Headers('host') host?: string,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.customerAuth.verifyOtp(dto, {
      apiKey,
      origin,
      host,
      tenantId: pickTenantId(dto.tenant_id, tenantId),
    });
  }
}
