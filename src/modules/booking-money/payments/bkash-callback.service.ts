import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BkashGateway, type BkashPayment } from '../gateways/bkash.gateway.js';
import {
  CheckoutService,
  executeMayBeRunning,
  returnLocation,
  type CheckoutOutcome,
} from './checkout.service.js';

type Payment = NonNullable<Awaited<ReturnType<CheckoutService['find']>>>;

@Injectable()
export class BkashCallbackService {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly bkash: BkashGateway,
  ) {}

  /**
   * The browser coming back from bKash. The query string is not trusted: it
   * only says whether to try `execute`; bKash's own answer decides the rest.
   * Opening the URL again re-checks a payment left pending.
   */
  async handle(paymentId: string, status: string) {
    const payment = paymentId
      ? await this.checkout.find('BKASH', paymentId)
      : null;
    if (!payment) {
      throw new NotFoundException('Unknown bKash payment');
    }
    const outcome = await this.resolve(payment, status);
    return { outcome, location: returnLocation(payment, outcome) };
  }

  /**
   * Before another checkout is opened: a PENDING payment may already have taken
   * the money, so bKash is asked about it first.
   */
  async recheckPending(bookingId: bigint): Promise<void> {
    for (const payment of await this.checkout.pendingBkash(bookingId)) {
      const result = await this.bkash
        .query(payment.gatewayTxnId)
        .catch(() => null);
      if (result?.completed && this.matches(payment, result)) {
        await this.checkout.settle(payment.id, result.trxId);
        throw new ConflictException(
          'An earlier bKash payment for this booking went through',
        );
      }
      if (
        result?.status !== 'Initiated' ||
        executeMayBeRunning(payment.claimedAt)
      ) {
        throw new ConflictException(
          'An earlier bKash payment is still being confirmed; try again shortly',
        );
      }
      await this.checkout.fail(payment.id);
    }
  }

  /**
   * The scheduled check of a payment whose outcome we never learned. True
   * when nothing is left to find out.
   */
  async recheck(payment: Payment): Promise<boolean> {
    const result = await this.bkash.query(payment.gatewayTxnId);
    if (result.completed) {
      if (!this.matches(payment, result)) {
        return false;
      }
      await this.checkout.settle(payment.id, result.trxId);
      return true;
    }
    if (
      result.status !== 'Initiated' ||
      executeMayBeRunning(payment.claimedAt)
    ) {
      return false;
    }
    await this.checkout.fail(payment.id);
    return true;
  }

  private matches(payment: Payment, result: BkashPayment): boolean {
    const same =
      result.amount === payment.amount &&
      result.currency === payment.currency.code &&
      result.invoice === payment.booking.bookingRef &&
      result.trxId !== '';
    if (!same) {
      this.checkout.mismatch(payment.id);
    }
    return same;
  }

  private async resolve(
    payment: Payment,
    status: string,
  ): Promise<CheckoutOutcome> {
    const paymentId = payment.gatewayTxnId;
    if (
      ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
        payment.status.code,
      )
    ) {
      return this.checkout.settle(payment.id, '');
    }
    let result: BkashPayment | null = null;
    const payable =
      status === 'success' && (await this.checkout.payable(payment));
    // Execute is what takes the money: never for a booking that cannot use it.
    const claimed = payable && (await this.checkout.claim(payment.id));
    if (claimed) {
      result = await this.bkash.execute(paymentId).catch(() => null);
    }
    // No clear answer from execute (timeout, repeated call): ask bKash.
    if (!result?.completed) {
      result = await this.bkash.query(paymentId).catch(() => null);
    }
    if (!result) {
      return 'pending';
    }
    if (result.completed) {
      return this.matches(payment, result)
        ? this.checkout.settle(payment.id, result.trxId)
        : 'pending';
    }
    // Only bKash saying `Initiated` proves no money was taken.
    if (result.status !== 'Initiated') {
      return 'pending';
    }
    // A cancel or failure can arrive while execute is still running.
    if (executeMayBeRunning(payment.claimedAt) && !claimed) {
      return 'pending';
    }
    // Leave alone a payment another request may be executing right now.
    const unpayable =
      status === 'success' && !payable && payment.status.code !== 'PENDING';
    if (claimed || unpayable || status === 'cancel' || status === 'failure') {
      await this.checkout.fail(payment.id);
      return 'failed';
    }
    return 'pending';
  }
}
