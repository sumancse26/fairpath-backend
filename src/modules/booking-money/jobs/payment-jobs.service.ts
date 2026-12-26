import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { DatabaseService } from '../../../database/database.service.js';
import { BkashCallbackService } from '../payments/bkash-callback.service.js';
import { CheckoutService } from '../payments/checkout.service.js';
import { SslCommerzCallbackService } from '../payments/sslcommerz-callback.service.js';
import { RefundSender } from '../refunds/refund-sender.service.js';

const BATCH = 50;
/** With the back-off below, about a day of checking. */
const MAX_ATTEMPTS = 30;

/**
 * Follows up what a callback or a request never finished. Every instance runs
 * these; rows are claimed one by one, so each is handled once.
 */
@Injectable()
export class PaymentJobs {
  private readonly logger = new Logger(PaymentJobs.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly checkout: CheckoutService,
    private readonly bkash: BkashCallbackService,
    private readonly sslcommerz: SslCommerzCallbackService,
    private readonly refunds: RefundSender,
  ) {}

  /**
   * Payments the provider may have taken without us knowing. Chosen by
   * `next_check_at`, not status: a cancelled payment can still have been paid.
   */
  @Interval(60_000)
  recheckPayments(): Promise<void> {
    return this.once('payments', async () => {
      const due = await this.db.payment.findMany({
        where: { nextCheckAt: { lte: new Date() } },
        select: {
          id: true,
          gatewayTxnId: true,
          nextCheckAt: true,
          checkAttempts: true,
          gatewayProvider: { select: { code: true } },
        },
        orderBy: { nextCheckAt: 'asc' },
        take: BATCH,
      });
      for (const row of due) {
        const attempts = row.checkAttempts + 1;
        const wait = Math.min(2 ** row.checkAttempts, 60) * 60_000;
        const { count } = await this.db.payment.updateMany({
          where: { id: row.id, nextCheckAt: row.nextCheckAt },
          data: {
            nextCheckAt:
              attempts >= MAX_ATTEMPTS ? null : new Date(Date.now() + wait),
            checkAttempts: attempts,
          },
        });
        if (count === 0) {
          continue;
        }
        const code = row.gatewayProvider.code as 'BKASH' | 'SSLCOMMERZ';
        const done = await this.attempt(`payment ${row.id}`, async () => {
          const payment = await this.checkout.find(code, row.gatewayTxnId);
          if (!payment) {
            return false;
          }
          if (
            ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(
              payment.status.code,
            )
          ) {
            return true;
          }
          return code === 'BKASH'
            ? this.bkash.recheck(payment)
            : this.sslcommerz.recheck(payment);
        });
        if (done) {
          await this.db.payment.update({
            where: { id: row.id },
            data: { nextCheckAt: null },
          });
        } else if (attempts >= MAX_ATTEMPTS) {
          this.logger.warn(
            `Stopped checking ${code} payment ${row.id}; confirm it in the merchant panel`,
          );
        }
      }
    });
  }

  /** Refunds committed but never handed to the provider. */
  @Interval(60_000)
  sendRefunds(): Promise<void> {
    return this.once('send', async () => {
      const due = await this.db.refund.findMany({
        where: { sentAt: null, status: { code: 'REQUESTED' } },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      for (const { id } of due) {
        await this.attempt(`refund ${id}`, () => this.refunds.send(id));
      }
    });
  }

  /** Sent refunds with no answer: ask, never resend. */
  @Interval(30 * 60_000)
  checkRefunds(): Promise<void> {
    return this.once('check', async () => {
      const sentBefore = new Date(Date.now() - 11 * 60_000);
      // Paged by id, so long-unanswered refunds do not hide newer ones.
      let after = 0n;
      for (;;) {
        const due = await this.db.refund.findMany({
          where: {
            id: { gt: after },
            sentAt: { lt: sentBefore },
            status: { code: 'REQUESTED' },
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: BATCH,
        });
        for (const { id } of due) {
          await this.attempt(`refund ${id}`, () => this.refunds.check(id));
          after = id;
        }
        if (due.length < BATCH) {
          return;
        }
      }
    });
  }

  /** Skips a run while the previous one is still going. */
  private async once(name: string, work: () => Promise<void>): Promise<void> {
    if (this.running.has(name)) {
      return;
    }
    this.running.add(name);
    try {
      await work();
    } catch (error) {
      this.logger.error(`Job ${name} failed: ${String(error)}`);
    } finally {
      this.running.delete(name);
    }
  }

  /** One row failing must not stop the others. */
  private async attempt<T>(
    what: string,
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      this.logger.warn(`Could not process ${what}: ${String(error)}`);
      return undefined;
    }
  }
}
