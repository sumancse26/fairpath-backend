import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import { LedgerService } from '../common/ledger.service.js';
import { assetAccount, paymentLedger } from '../common/ledger.js';
import { TicketSigner } from '../common/ticket-signer.js';

type Tx = Prisma.TransactionClient;

export interface CaptureResult {
  /** True when the booking was confirmed and tickets issued. */
  confirmed: boolean;
  ticketNos: string[];
}

/**
 * Settles a payment: seats become sold, the payment is CAPTURED, the ledger
 * is posted, the booking goes PAID then CONFIRMED and tickets are issued. A
 * payment for a booking that has already expired is kept and queued for a
 * full refund instead. Runs inside the caller's transaction.
 */
/** Without 0, 1, I and O, which are easy to misread. */
const TICKET_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

@Injectable()
export class PaymentCaptureService {
  constructor(
    private readonly ops: OperationsAccessService,
    private readonly ledger: LedgerService,
    private readonly signer: TicketSigner,
  ) {}

  async capture(tx: Tx, paymentId: bigint): Promise<CaptureResult> {
    await this.ops.lock(tx, `payment:${paymentId}`);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        id: true,
        tenantId: true,
        bookingId: true,
        amount: true,
        currencyId: true,
        status: { select: { code: true } },
        paymentMethod: { select: { code: true } },
      },
    });
    if (payment.status.code === 'CAPTURED') {
      return { confirmed: false, ticketNos: [] };
    }

    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: payment.bookingId },
      select: {
        id: true,
        bookingRef: true,
        status: { select: { code: true } },
        bookingItems: {
          select: {
            id: true,
            tripId: true,
            tripUnitId: true,
            totalAmount: true,
            status: { select: { code: true } },
            itemType: { select: { code: true } },
          },
          orderBy: { id: 'asc' },
        },
        bookingPriceLines: {
          select: {
            taxAmount: true,
            totalAmount: true,
            componentType: { select: { code: true } },
          },
        },
      },
    });

    const tripIds = [
      ...new Set(
        booking.bookingItems.flatMap((i) =>
          i.tripId === null ? [] : [i.tripId],
        ),
      ),
    ].sort((a, b) => (a < b ? -1 : 1));
    for (const tripId of tripIds) {
      await this.ops.lockTrip(tx, tripId);
      await this.ops.expireHolds(tx, tripId);
    }
    const fresh = await tx.booking.findUniqueOrThrow({
      where: { id: booking.id },
      select: { status: { select: { code: true } } },
    });

    const [capturedId, bookingStatus] = await Promise.all([
      this.ops.idOf('PAYMENT_STATUS', 'CAPTURED'),
      this.bookingStatusIds(),
    ]);

    if (fresh.status.code !== 'HELD') {
      await this.keepLatePayment(
        tx,
        payment,
        capturedId,
        'Payment received after the booking expired; full refund due',
      );
      return { confirmed: false, ticketNos: [] };
    }
    const deadTrips = await tx.trip.count({
      where: {
        id: { in: tripIds },
        status: { code: { in: ['CANCELLED', 'DEPARTED', 'COMPLETED'] } },
      },
    });
    if (deadTrips > 0) {
      await this.keepLatePayment(
        tx,
        payment,
        capturedId,
        'Payment received for a trip that was cancelled or has left; full refund due',
      );
      return { confirmed: false, ticketNos: [] };
    }

    const items = await tx.bookingItem.findMany({
      where: {
        bookingId: booking.id,
        status: { code: 'ACTIVE' },
        itemType: { code: 'SEAT' },
      },
      select: { id: true, tripId: true, tripUnitId: true, totalAmount: true },
      orderBy: { id: 'asc' },
    });
    const counts = new Map<bigint, number>();
    for (const item of items) {
      if (item.tripUnitId !== null) {
        counts.set(item.tripUnitId, (counts.get(item.tripUnitId) ?? 0) + 1);
      }
    }
    const itemsTotal = items.reduce((s, i) => s + Number(i.totalAmount), 0);
    const discount = booking.bookingPriceLines
      .filter((l) => l.componentType.code === 'DISCOUNT')
      .reduce((s, l) => s - Number(l.totalAmount), 0);
    // The booking changed after this payment was started: never confirm it
    // for the wrong amount (or fail the gateway's callback); refund instead.
    if (Number(payment.amount) + discount !== itemsTotal) {
      await this.keepLatePayment(
        tx,
        payment,
        capturedId,
        'Payment amount no longer matches the booking; full refund due',
      );
      return { confirmed: false, ticketNos: [] };
    }

    await this.ops.moveHeldToSold(tx, counts);

    await tx.payment.update({
      where: { id: paymentId },
      data: { statusId: capturedId },
    });
    await tx.booking.update({
      where: { id: booking.id },
      data: { statusId: bookingStatus.PAID },
    });
    // Other checkouts still open for this booking must not charge it again.
    await tx.payment.updateMany({
      where: {
        bookingId: booking.id,
        id: { not: paymentId },
        status: { code: { in: ['INITIATED', 'PENDING'] } },
      },
      data: { statusId: await this.ops.idOf('PAYMENT_STATUS', 'CANCELLED') },
    });

    const tax = booking.bookingPriceLines.reduce(
      (s, l) => s + Number(l.taxAmount),
      0,
    );
    await this.ledger.post(tx, {
      tenantId: payment.tenantId,
      currencyId: payment.currencyId,
      refType: 'PAYMENT',
      refId: payment.id,
      lines: paymentLedger({
        methodCode: payment.paymentMethod.code,
        paid: Number(payment.amount),
        discount,
        itemsTotal,
        tax,
      }),
    });

    const ticketNos = await this.issueTickets(
      tx,
      payment.tenantId,
      booking.bookingRef,
      items,
    );
    await tx.booking.update({
      where: { id: booking.id },
      data: { statusId: bookingStatus.CONFIRMED },
    });

    const events: [string, string, Record<string, unknown>][] = [
      [
        'PAYMENT_CAPTURED',
        'PAYMENT',
        { payment_id: Number(payment.id), amount: Number(payment.amount) },
      ],
      [
        'BOOKING_CONFIRMED',
        'BOOKING',
        { booking_id: Number(booking.id), booking_ref: booking.bookingRef },
      ],
      [
        'TICKET_ISSUED',
        'TICKET',
        { booking_id: Number(booking.id), ticket_nos: ticketNos },
      ],
    ];
    for (const [eventCode, topicCode, payload] of events) {
      await this.ops.writeOutbox(tx, {
        tenantId: payment.tenantId,
        eventCode,
        topicCode,
        payload: payload as Prisma.InputJsonValue,
      });
    }
    return { confirmed: true, ticketNos };
  }

  /** Records a failed gateway attempt. */
  async fail(tx: Tx, paymentId: bigint): Promise<void> {
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        id: true,
        tenantId: true,
        bookingId: true,
        status: { select: { code: true } },
      },
    });
    if (
      payment.status.code !== 'INITIATED' &&
      payment.status.code !== 'PENDING'
    ) {
      return;
    }
    await tx.payment.update({
      where: { id: paymentId },
      data: { statusId: await this.ops.idOf('PAYMENT_STATUS', 'FAILED') },
    });
    await this.ops.writeOutbox(tx, {
      tenantId: payment.tenantId,
      eventCode: 'PAYMENT_FAILED',
      topicCode: 'PAYMENT',
      payload: {
        payment_id: Number(payment.id),
        booking_id: Number(payment.bookingId),
      },
    });
  }

  private async bookingStatusIds() {
    const [PAID, CONFIRMED] = await Promise.all([
      this.ops.idOf('BOOKING_STATUS', 'PAID'),
      this.ops.idOf('BOOKING_STATUS', 'CONFIRMED'),
    ]);
    return { PAID, CONFIRMED };
  }

  /**
   * Money arrived for a booking that is no longer HELD (it expired). Keep the
   * payment, book it in the ledger as a prepayment and queue a full refund.
   */
  private async keepLatePayment(
    tx: Tx,
    payment: {
      id: bigint;
      tenantId: bigint;
      bookingId: bigint;
      amount: bigint;
      currencyId: bigint;
      paymentMethod: { code: string };
    },
    capturedId: bigint,
    reason: string,
  ): Promise<void> {
    await tx.payment.update({
      where: { id: payment.id },
      data: { statusId: capturedId },
    });
    await this.ledger.post(tx, {
      tenantId: payment.tenantId,
      currencyId: payment.currencyId,
      refType: 'PAYMENT',
      refId: payment.id,
      lines: [
        {
          account: assetAccount(payment.paymentMethod.code),
          debit: Number(payment.amount),
          credit: 0,
        },
        {
          account: 'LIABILITY_CUSTOMER_WALLET',
          debit: 0,
          credit: Number(payment.amount),
        },
      ],
    });
    await tx.refund.create({
      data: {
        tenantId: payment.tenantId,
        bookingId: payment.bookingId,
        paymentId: payment.id,
        amount: payment.amount,
        reason,
        statusId: await this.ops.idOf('REFUND_STATUS', 'PENDING_APPROVAL'),
      },
    });
  }

  private async issueTickets(
    tx: Tx,
    tenantId: bigint,
    bookingRef: string,
    items: { id: bigint; tripId: bigint | null; tripUnitId: bigint | null }[],
  ): Promise<string[]> {
    const statusId = await this.ops.idOf('TICKET_STATUS', 'ISSUED');
    const now = new Date();
    const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const ticketNos: string[] = [];
    for (const item of items) {
      let ticketNo = '';
      for (let attempt = 0; attempt < 10; attempt++) {
        // Long and random: the number alone must not be guessable.
        const candidate = `TKT-${ym}-${Array.from(
          { length: 12 },
          () => TICKET_ALPHABET[randomInt(TICKET_ALPHABET.length)],
        ).join('')}`;
        const clash = await tx.ticket.findUnique({
          where: { ticketNo: candidate },
          select: { id: true },
        });
        if (!clash) {
          ticketNo = candidate;
          break;
        }
      }
      if (!ticketNo) {
        throw new Error('Could not allocate a ticket number');
      }
      const signed = this.signer.sign({
        v: 1,
        tn: ticketNo,
        bi: Number(item.id),
        tr: Number(item.tripId ?? 0),
        un: Number(item.tripUnitId ?? 0),
        bk: bookingRef,
      });
      await tx.ticket.create({
        data: {
          tenantId,
          bookingItemId: item.id,
          ticketNo,
          qrCodePayload: signed.payload,
          qrSignature: signed.signature,
          statusId,
          issuedAt: now,
        },
      });
      ticketNos.push(ticketNo);
    }
    return ticketNos;
  }
}
