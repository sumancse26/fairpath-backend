import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { DatabaseService } from '../../database/database.service.js';
import { BookingCancelService } from '../booking-money/bookings/booking-cancel.service.js';
import {
  BOOKING_SELECT,
  PAYMENT_SELECT,
  PRICE_LINE_SELECT,
  TICKET_SELECT,
  TRAVELER_SELECT,
  toBooking,
  toPayment,
  toPriceLine,
  toTicket,
  toTraveler,
} from '../booking-money/bookings/bookings.service.js';
import { qrText } from '../booking-money/tickets/tickets.service.js';

const MAX_BOOKINGS = 100;

const SELECT = {
  ...BOOKING_SELECT,
  tenant: { select: { name: true } },
  bookingItems: {
    orderBy: { id: 'asc' },
    select: {
      id: true,
      traveler: { select: { seatLabel: true } },
      trip: {
        select: {
          id: true,
          tripCode: true,
          offeringSnapshot: true,
          tripStops: {
            orderBy: { seq: 'asc' },
            select: {
              scheduledArr: true,
              scheduledDep: true,
              location: { select: { name: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.BookingSelect;

type Row = Prisma.BookingGetPayload<{ select: typeof SELECT }>;

/** A person's own bookings across every operator, found by their identity. */
@Injectable()
export class MyBookingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly cancellations: BookingCancelService,
  ) {}

  async list(identityId: bigint) {
    const rows = await this.db.booking.findMany({
      where: { customerProfile: { identityId } },
      select: SELECT,
      orderBy: { id: 'desc' },
      take: MAX_BOOKINGS,
    });
    return rows.map(toSummary);
  }

  async get(identityId: bigint, bookingRef: string) {
    const row = await this.db.booking.findFirst({
      where: { bookingRef, customerProfile: { identityId } },
      select: {
        ...SELECT,
        travelers: { select: TRAVELER_SELECT, orderBy: { id: 'asc' } },
        bookingPriceLines: {
          select: PRICE_LINE_SELECT,
          orderBy: { id: 'asc' },
        },
        payments: { select: PAYMENT_SELECT, orderBy: { id: 'asc' } },
      },
    });
    if (!row) {
      throw new NotFoundException(`Booking ${bookingRef} not found`);
    }
    const tickets = await this.db.ticket.findMany({
      where: { bookingItem: { bookingId: row.id } },
      orderBy: { id: 'asc' },
      select: TICKET_SELECT,
    });
    const seatOf = new Map(
      row.bookingItems.map((i) => [Number(i.id), i.traveler?.seatLabel]),
    );
    return {
      ...toSummary(row),
      cancellation: await this.cancellations.preview(row.tenantId, row.id),
      travelers: row.travelers
        .map(toTraveler)
        .map(({ name, seat_label, type }) => ({ name, seat_label, type })),
      price_lines: row.bookingPriceLines
        .map(toPriceLine)
        .map(({ component_type, total_amount }) => ({
          component_type,
          total_amount,
        })),
      payments: row.payments.map(toPayment).map((p) => ({
        method: p.payment_method,
        status: p.status,
        amount: p.amount,
        gateway_txn_id: p.gateway_txn_id,
      })),
      tickets: tickets.map(toTicket).map((t) => ({
        ticket_no: t.ticket_no,
        status: t.status,
        seat_label: seatOf.get(t.booking_item_id) ?? null,
        qr:
          t.qr_code_payload && t.qr_signature
            ? qrText(t.qr_code_payload, t.qr_signature)
            : null,
      })),
    };
  }
}

function toSummary(row: Row) {
  const trip = row.bookingItems.find((i) => i.trip)?.trip ?? null;
  const first = trip?.tripStops[0];
  const last = trip?.tripStops.at(-1);
  const offering = trip?.offeringSnapshot as { name?: unknown } | null;
  // Only what the customer needs: no branch, agent or rule versions.
  const booking = toBooking(row);
  return {
    id: booking.id,
    booking_ref: booking.booking_ref,
    operator: { id: booking.tenant_id, name: row.tenant.name },
    status: booking.status,
    total_amount: booking.total_amount,
    currency: booking.currency,
    created_at: booking.created_at,
    seats: row.bookingItems.flatMap((i) =>
      i.traveler?.seatLabel ? [i.traveler.seatLabel] : [],
    ),
    trip: trip && {
      id: Number(trip.id),
      trip_code: trip.tripCode,
      offering_name: typeof offering?.name === 'string' ? offering.name : '',
      origin: first?.location.name ?? '',
      destination: last?.location.name ?? '',
      departs_at: first?.scheduledDep?.toISOString() ?? null,
      arrives_at: last?.scheduledArr?.toISOString() ?? null,
    },
  };
}
