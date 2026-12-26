import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator.js';
import { BkashCallbackService } from './bkash-callback.service.js';

/** Where bKash sends the customer's browser after checkout. */
@Public()
@Controller('payments/bkash')
export class BkashCallbackController {
  constructor(private readonly callbacks: BkashCallbackService) {}

  @Get('callback')
  async callback(
    @Query('paymentID') paymentId: string | undefined,
    @Query('status') status: string | undefined,
    @Res() res: Response,
  ) {
    const { outcome, location } = await this.callbacks.handle(
      String(paymentId ?? ''),
      String(status ?? ''),
    );
    if (location) {
      res.redirect(303, location);
    } else {
      res.json({ payment_status: outcome });
    }
  }
}
