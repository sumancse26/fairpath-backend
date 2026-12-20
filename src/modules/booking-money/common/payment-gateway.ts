import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface GatewaySession {
  gatewayTxnId: string;
  /** Where to send the customer to pay; null for methods settled on the spot. */
  redirectUrl: string | null;
}

/** A payment provider. Real providers (bKash, SSLCommerz...) implement this. */
export abstract class PaymentGateway {
  abstract createSession(input: {
    bookingRef: string;
    amount: number;
    currency: string;
    returnUrl?: string;
  }): Promise<GatewaySession>;

  /** Sends money back for a captured transaction. */
  abstract refund(input: {
    gatewayTxnId: string;
    amount: number;
  }): Promise<void>;
}

/** PAYMENT_METHOD code -> PAYMENT_GATEWAY code. */
export const GATEWAY_FOR_METHOD: Record<string, string> = {
  BKASH: 'BKASH',
  NAGAD: 'NAGAD',
  ROCKET: 'SSLCOMMERZ',
  CREDIT_CARD: 'SSLCOMMERZ',
  DEBIT_CARD: 'SSLCOMMERZ',
  NET_BANKING: 'SSLCOMMERZ',
  IN_APP_WALLET: 'WALLET',
  COUNTER_CASH: 'MANUAL',
  AGENT_CREDIT: 'MANUAL',
};

/** Methods that are paid on the spot, with no gateway round trip. */
export const IMMEDIATE_METHODS = new Set(['COUNTER_CASH', 'IN_APP_WALLET']);

/**
 * Stand-in provider: hands out a session id and a checkout URL, and the signed
 * webhook completes the payment. Replace by a real adapter per provider.
 */
@Injectable()
export class StubPaymentGateway extends PaymentGateway {
  constructor(private readonly config: ConfigService) {
    super();
  }

  createSession(input: {
    bookingRef: string;
    returnUrl?: string;
  }): Promise<GatewaySession> {
    const id = randomBytes(8).toString('hex').toUpperCase();
    const base =
      this.config.get<string>('PAYMENT_CHECKOUT_BASE_URL') ||
      'https://checkout.paygate.example';
    const url = new URL(`/session/${id}`, base);
    url.searchParams.set('ref', input.bookingRef);
    if (input.returnUrl) {
      url.searchParams.set('return_url', input.returnUrl);
    }
    return Promise.resolve({
      gatewayTxnId: `TRX_${id}`,
      redirectUrl: url.toString(),
    });
  }

  refund(): Promise<void> {
    return Promise.resolve();
  }
}
