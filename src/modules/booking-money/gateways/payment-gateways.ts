import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  StubPaymentGateway,
  type PaymentGateway,
} from '../common/payment-gateway.js';
import { BkashGateway } from './bkash.gateway.js';
import { SslCommerzGateway } from './sslcommerz.gateway.js';

/** Picks the adapter for a PAYMENT_GATEWAY code. */
@Injectable()
export class PaymentGateways {
  constructor(
    private readonly config: ConfigService,
    private readonly bkash: BkashGateway,
    private readonly sslcommerz: SslCommerzGateway,
    private readonly stub: StubPaymentGateway,
  ) {}

  /** Whether real credentials exist for this provider. */
  isLive(code: string): boolean {
    const setting = {
      BKASH: 'BKASH_APP_KEY',
      SSLCOMMERZ: 'SSLCOMMERZ_STORE_ID',
    }[code];
    return Boolean(setting && this.config.get<string>(setting));
  }

  /** Without credentials: the stub in development, 503 in production. */
  for(code: string): PaymentGateway {
    if (this.isLive(code)) {
      return code === 'BKASH' ? this.bkash : this.sslcommerz;
    }
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new ServiceUnavailableException(
        `The ${code} payment gateway is not configured`,
      );
    }
    return this.stub;
  }
}
