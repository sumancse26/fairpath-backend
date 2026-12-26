import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SslCommerzGateway } from '../gateways/sslcommerz.gateway.js';
import { text } from '../gateways/gateway-util.js';
import {
  CheckoutService,
  returnLocation,
  type CheckoutOutcome,
} from './checkout.service.js';

type Post = Record<string, unknown>;
type Payment = NonNullable<Awaited<ReturnType<CheckoutService['find']>>>;

@Injectable()
export class SslCommerzCallbackService {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly sslcommerz: SslCommerzGateway,
  ) {}

  /** Server-to-server notification; must be signed. */
  async ipn(post: Post): Promise<void> {
    if (!this.sslcommerz.validSignature(post)) {
      throw new ForbiddenException('Invalid signature');
    }
    const payment = await this.find(post);
    const status = text(post.status);
    if (status === 'VALID' || status === 'VALIDATED') {
      await this.verify(payment, text(post.val_id));
    } else if (status === 'FAILED' || status === 'CANCELLED') {
      await this.checkout.fail(payment.id);
    }
  }

  /**
   * The browser coming back. On success the transaction is confirmed with
   * SSLCommerz; fail and cancel only redirect, as anyone could post them.
   */
  async browserReturn(post: Post, page: 'success' | 'fail' | 'cancel') {
    const payment = await this.find(post);
    const outcome: CheckoutOutcome =
      page === 'success'
        ? await this.verify(payment, text(post.val_id)).catch(
            () => 'pending' as const,
          )
        : 'failed';
    return { outcome, location: returnLocation(payment, outcome) };
  }

  /**
   * The scheduled check, for an IPN that never arrived. True once recorded; an
   * unpaid checkout cannot be told apart from one not paid yet.
   */
  async recheck(payment: Payment): Promise<boolean> {
    for (const valId of await this.sslcommerz.findValIds(
      payment.gatewayTxnId,
    )) {
      const outcome = await this.verify(payment, valId);
      if (outcome !== 'pending') {
        return true;
      }
    }
    return false;
  }

  private async find(post: Post): Promise<Payment> {
    const tranId = text(post.tran_id);
    const payment = tranId
      ? await this.checkout.find('SSLCOMMERZ', tranId)
      : null;
    if (!payment) {
      throw new NotFoundException('Unknown SSLCommerz transaction');
    }
    return payment;
  }

  private async verify(
    payment: Payment,
    valId: string,
  ): Promise<CheckoutOutcome> {
    if (!valId) {
      return 'pending';
    }
    const result = await this.sslcommerz.validate(valId);
    if (!result.valid) {
      return 'pending';
    }
    if (
      result.tranId !== payment.gatewayTxnId ||
      result.amount !== payment.amount ||
      result.currency !== payment.currency.code ||
      !result.bankTranId
    ) {
      this.checkout.mismatch(payment.id);
      return 'pending';
    }
    return this.checkout.settle(payment.id, result.bankTranId);
  }
}
