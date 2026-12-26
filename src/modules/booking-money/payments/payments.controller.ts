import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { TenantScope } from '../../catalog/common/tenant-scope.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  CustomerAuth,
  StaffOrCustomerAuth,
} from '../../customers-integration/customer-auth/customer-auth.decorator.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import {
  initiatePaymentSchema,
  type InitiatePaymentDto,
} from '../dto/booking.dto.js';
import { PaymentsService } from './payments.service.js';

/** Customers pay their own bookings; staff (payment.capture) take payments at the counter. */
@CustomerAuth()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Customers cannot read `/lookups`, so the methods they may pick come from here. */
  @Get('methods')
  @StaffOrCustomerAuth()
  @ResponseMessage('Payment methods retrieved successfully')
  methods() {
    return this.payments.onlineMethods();
  }

  @Post('initiate')
  @StaffOrCustomerAuth()
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Payment initiated successfully')
  initiate(
    @Body({ schema: initiatePaymentSchema }) dto: InitiatePaymentDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() user: AuthUser | CustomerPrincipal,
    @TenantScope() tenantId?: string,
  ) {
    return this.payments.initiate(user, dto, idempotencyKey, tenantId);
  }
}

/** Called by the payment gateway; authenticated by its HMAC signature, not a token. */
@Public()
@Controller('payments')
export class PaymentWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Webhook received')
  webhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-signature') signature: string | undefined,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature);
  }
}
