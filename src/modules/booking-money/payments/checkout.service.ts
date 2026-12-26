import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import {
  DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
  OperationsAccessService,
} from '../../operations-allocation/common/operations-access.service.js';
import { PaymentCaptureService } from './payment-capture.service.js';
import { tripSellable, webhookAction } from './payment-rules.js';

/** What the customer's browser is told after checkout. */
export type CheckoutOutcome = 'success' | 'failed' | 'pending' | 'refund_due';

const SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  gatewayTxnId: true,
  amount: true,
  returnUrl: true,
  claimedAt: true,
  currency: { select: { code: true } },
  status: { select: { code: true } },
  booking: {
    select: {
      bookingRef: true,
      createdAt: true,
      status: { select: { code: true } },
      bookingItems: {
        where: { status: { code: 'ACTIVE' } },
        select: {
          trip: {
            select: {
              status: { select: { code: true } },
              tripStops: {
                select: { scheduledDep: true },
                orderBy: { seq: 'asc' as const },
                take: 1,
              },
            },
          },
        },
      },
    },
  },
};

/** What the bKash and SSLCommerz callbacks share. */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly capture: PaymentCaptureService,
  ) {}

  find(gateway: 'BKASH' | 'SSLCOMMERZ', gatewayTxnId: string) {
    return this.db.payment.findFirst({
      where: { gatewayTxnId, gatewayProvider: { code: gateway } },
      select: SELECT,
    });
  }

  /** bKash payments of a booking where execute was tried and not settled. */
  pendingBkash(bookingId: bigint) {
    return this.db.payment.findMany({
      where: {
        bookingId,
        gatewayProvider: { code: 'BKASH' },
        status: { code: 'PENDING' },
      },
      select: SELECT,
    });
  }

  /** Whether money may still be taken for this booking. */
  async payable(
    payment: NonNullable<Awaited<ReturnType<CheckoutService['find']>>>,
  ): Promise<boolean> {
    const { booking, tenantId } = payment;
    const ttl = await this.ops.numberSetting(
      tenantId,
      'BOOKING_PAYMENT_TTL_MINUTES',
      DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
    );
    const now = new Date();
    return (
      booking.status.code === 'HELD' &&
      booking.createdAt.getTime() + ttl * 60_000 > now.getTime() &&
      booking.bookingItems.every(
        (i) =>
          !i.trip ||
          tripSellable(
            i.trip.status.code,
            i.trip.tripStops[0]?.scheduledDep ?? null,
            now,
          ),
      )
    );
  }

  /** Claims a payment before asking the provider to take the money. */
  async claim(paymentId: bigint): Promise<boolean> {
    const { count } = await this.db.payment.updateMany({
      where: {
        id: paymentId,
        status: { code: { in: ['INITIATED', 'FAILED'] } },
      },
      data: {
        statusId: await this.ops.idOf('PAYMENT_STATUS', 'PENDING'),
        claimedAt: new Date(),
        nextCheckAt: new Date(Date.now() + 2 * 60_000),
        checkAttempts: 0,
      },
    });
    return count === 1;
  }

  /** Records money the provider has confirmed it took. Safe to repeat. */
  async settle(
    paymentId: bigint,
    gatewayRef: string,
  ): Promise<CheckoutOutcome> {
    return this.db.$transaction(
      async (tx) => {
        await this.ops.lock(tx, `payment:${paymentId}`);
        const current = await tx.payment.findUniqueOrThrow({
          where: { id: paymentId },
          select: {
            status: { select: { code: true } },
            booking: { select: { status: { select: { code: true } } } },
          },
        });
        if (webhookAction(current.status.code, 'SUCCESS') === 'IGNORE') {
          await tx.payment.update({
            where: { id: paymentId },
            data: { nextCheckAt: null },
          });
          return ['CONFIRMED', 'PAID', 'BOARDED'].includes(
            current.booking.status.code,
          )
            ? 'success'
            : 'refund_due';
        }
        await tx.payment.update({
          where: { id: paymentId },
          data: { gatewayRef, nextCheckAt: null },
        });
        const { confirmed } = await this.capture.capture(tx, paymentId);
        return confirmed ? 'success' : 'refund_due';
      },
      { timeout: 30_000 },
    );
  }

  async fail(paymentId: bigint): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await this.ops.lock(tx, `payment:${paymentId}`);
      await this.capture.fail(tx, paymentId);
    });
  }

  /** A provider confirmation that does not match our record needs a person. */
  mismatch(paymentId: bigint): void {
    this.logger.error(
      `Payment ${paymentId}: the gateway's amount, currency or reference does not match; check it by hand`,
    );
  }
}

/**
 * A just-claimed payment may still be executing, so bKash saying `Initiated`
 * does not yet prove that no money was taken.
 */
export function executeMayBeRunning(claimedAt: Date | null): boolean {
  return claimedAt !== null && Date.now() - claimedAt.getTime() < 60_000;
}

/** The stored return URL with the outcome added; null when none was given. */
export function returnLocation(
  payment: { returnUrl: string | null; bookingId: bigint },
  outcome: CheckoutOutcome,
): string | null {
  if (!payment.returnUrl) {
    return null;
  }
  const url = new URL(payment.returnUrl);
  url.searchParams.set('payment_status', outcome);
  url.searchParams.set('booking_id', String(payment.bookingId));
  return url.toString();
}
