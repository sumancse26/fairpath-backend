import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import { SslCommerzCallbackService } from './sslcommerz-callback.service.js';

type Form = Record<string, unknown> | undefined;

/** The form posts SSLCommerz makes, from its servers (IPN) and the browser. */
@Public()
@Controller('payments/sslcommerz')
export class SslCommerzCallbackController {
  constructor(private readonly callbacks: SslCommerzCallbackService) {}

  /** All IPNs come from a few addresses, so the per-IP limit does not apply. */
  @SkipThrottle()
  @Post('ipn')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('IPN received')
  async ipn(@Body() body: Form) {
    await this.callbacks.ipn(body ?? {});
    return { status: 'RECEIVED' };
  }

  @Post('success')
  success(@Body() body: Form, @Res() res: Response) {
    return this.back(body, 'success', res);
  }

  @Post('fail')
  fail(@Body() body: Form, @Res() res: Response) {
    return this.back(body, 'fail', res);
  }

  @Post('cancel')
  cancel(@Body() body: Form, @Res() res: Response) {
    return this.back(body, 'cancel', res);
  }

  private async back(
    body: Form,
    page: 'success' | 'fail' | 'cancel',
    res: Response,
  ) {
    const { outcome, location } = await this.callbacks.browserReturn(
      body ?? {},
      page,
    );
    if (location) {
      res.redirect(303, location);
    } else {
      res.json({ payment_status: outcome });
    }
  }
}
