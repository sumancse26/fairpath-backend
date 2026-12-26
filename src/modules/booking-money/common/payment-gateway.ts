import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface GatewaySession {
  gatewayTxnId: string;
  /** Where to send the customer to pay; null for methods settled on the spot. */
  redirectUrl: string | null;
}

export interface SessionInput {
  bookingRef: string;
  /** Minor units (poisha). */
  amount: number;
  currency: string;
  returnUrl?: string;
  customer: { name: string; email: string | null; phone: string | null };
  itemCount: number;
}

export interface RefundInput {
  gatewayTxnId: string;
  /** The provider's capture reference (bKash trxID, SSLCommerz bank_tran_id). */
  gatewayRef: string | null;
  /** Minor units. */
  amount: number;
  reason: string;
  refundId: number;
}

/** `PENDING`: accepted or unknown; the money is not confirmed as sent back. */
export interface RefundOutcome {
  status: 'PROCESSED' | 'PENDING';
  /** The provider's id for this refund, when it gives one. */
  reference: string | null;
}

export interface RefundStatusInput extends RefundInput {
  reference: string | null;
  /** Provider refund ids already counted for other refunds. */
  knownReferences: string[];
}

/** `ABSENT`: the provider shows no such refund, so it is safe to send. */
export type RefundState =
  | { state: 'PROCESSED'; reference: string | null }
  | { state: 'ABSENT' | 'UNKNOWN' };

/** The provider answered and refused: nothing was done. */
export class GatewayRejectedError extends Error {}

/** A payment provider. */
export abstract class PaymentGateway {
  abstract createSession(input: SessionInput): Promise<GatewaySession>;

  /** Sends money back for a captured transaction. */
  abstract refund(input: RefundInput): Promise<RefundOutcome>;

  abstract refundStatus(input: RefundStatusInput): Promise<RefundState>;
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
 * Stand-in for development when a provider has no credentials: hands out a
 * session id and a checkout URL, and the signed webhook completes the payment.
 * Never used in production.
 */
@Injectable()
export class StubPaymentGateway extends PaymentGateway {
  constructor(private readonly config: ConfigService) {
    super();
  }

  createSession(input: SessionInput): Promise<GatewaySession> {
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

  refund(): Promise<RefundOutcome> {
    return Promise.resolve({ status: 'PROCESSED', reference: null });
  }

  refundStatus(): Promise<RefundState> {
    return Promise.resolve({ state: 'UNKNOWN' });
  }
}
