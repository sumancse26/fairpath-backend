import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import { TicketSigner } from '../common/ticket-signer.js';

/** Trip statuses a passenger can still board in. */
const BOARDABLE_TRIP_STATUSES = new Set(['OPEN', 'CLOSED', 'BOARDING']);
const SHORT_TICKET_NO = /^TKT-\d{6}-\d{6}$/;

const TICKET_SELECT = {
  id: true,
  tenantId: true,
  bookingItemId: true,
  ticketNo: true,
  qrCodePayload: true,
  qrSignature: true,
  issuedAt: true,
  status: { select: { code: true } },
  bookingItem: {
    select: {
      id: true,
      bookingId: true,
      status: { select: { code: true } },
      trip: {
        select: {
          tripCode: true,
          departureDate: true,
          status: { select: { code: true } },
        },
      },
      tripUnit: { select: { unitLabel: true } },
      booking: { select: { status: { select: { code: true } } } },
    },
  },
} satisfies Prisma.TicketSelect;

type TicketRow = Prisma.TicketGetPayload<{ select: typeof TICKET_SELECT }>;

/** The text a ticket's QR code carries. */
export function qrText(payload: string, signature: string): string {
  return `${payload}.${signature}`;
}

function qrMatches(
  row: { qrCodePayload: string | null; qrSignature: string | null },
  qr: string,
): boolean {
  return (
    row.qrCodePayload !== null &&
    row.qrSignature !== null &&
    qr === qrText(row.qrCodePayload, row.qrSignature)
  );
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly signer: TicketSigner,
  ) {}

  /**
   * Public check of a ticket: the signature is verified and the current state
   * reported. Only the trip and seat are shown, never traveler details.
   */
  async verify(ticketNo: string, qr?: string) {
    const row = await this.find(ticketNo);
    const {
      qr_code_payload: _payload,
      qr_signature: _signature,
      id: _id,
      tenant_id: _tenant,
      booking_item_id: _item,
      ...view
    } = this.view(row);
    return { ...view, ...(qr && { qr_matches: qrMatches(row, qr) }) };
  }

  /** Staff scan at the gate: an ISSUED ticket becomes USED and its item BOARDED. */
  async board(
    user: AuthUser | undefined,
    ticketNo: string,
    tenantHeader?: string,
    qr?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'booking.board',
      tenantHeader,
      false,
    );
    const row = await this.find(ticketNo);
    if (caller.tenantId !== undefined && caller.tenantId !== row.tenantId) {
      throw new NotFoundException(`Ticket ${ticketNo} not found`);
    }
    if (!this.signatureOk(row)) {
      throw new ConflictException('Ticket signature is not valid');
    }
    if (qr && !qrMatches(row, qr)) {
      throw new ConflictException('The scanned code does not match the ticket');
    }
    // Old numbers were short enough to guess, so they need the code itself.
    if (!qr && SHORT_TICKET_NO.test(row.ticketNo)) {
      throw new ConflictException('Scan the QR code to board this ticket');
    }
    const [issuedId, usedId, itemActiveId, itemBoardedId] = await Promise.all([
      this.ops.idOf('TICKET_STATUS', 'ISSUED'),
      this.ops.idOf('TICKET_STATUS', 'USED'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'ACTIVE'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'BOARDED'),
    ]);

    await this.db.$transaction(async (tx) => {
      // Same lock as cancellation, so a passenger is never boarded and
      // refunded at once.
      await this.ops.lock(tx, `booking-pay:${row.bookingItem.bookingId}`);
      const fresh = await tx.ticket.findUniqueOrThrow({
        where: { id: row.id },
        select: {
          status: { select: { code: true } },
          bookingItem: {
            select: {
              status: { select: { code: true } },
              booking: { select: { status: { select: { code: true } } } },
              trip: { select: { status: { select: { code: true } } } },
            },
          },
        },
      });
      if (fresh.status.code !== 'ISSUED') {
        throw new ConflictException(`Ticket is ${fresh.status.code}`);
      }
      if (fresh.bookingItem.status.code !== 'ACTIVE') {
        throw new ConflictException(
          `Booking item is ${fresh.bookingItem.status.code}`,
        );
      }
      if (
        fresh.bookingItem.booking.status.code !== 'CONFIRMED' &&
        fresh.bookingItem.booking.status.code !== 'BOARDED'
      ) {
        throw new ConflictException(
          `Booking is ${fresh.bookingItem.booking.status.code}`,
        );
      }
      const tripStatus = fresh.bookingItem.trip?.status.code ?? '';
      if (!BOARDABLE_TRIP_STATUSES.has(tripStatus)) {
        throw new ConflictException(
          `Trip is ${tripStatus}; boarding is closed`,
        );
      }
      const claimed = await tx.ticket.updateMany({
        where: { id: row.id, statusId: issuedId },
        data: { statusId: usedId },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Ticket was just used');
      }
      await tx.bookingItem.update({
        where: { id: row.bookingItemId },
        data: { statusId: itemBoardedId },
      });
      const remaining = await tx.bookingItem.count({
        where: { bookingId: row.bookingItem.bookingId, statusId: itemActiveId },
      });
      if (remaining === 0) {
        await tx.booking.update({
          where: { id: row.bookingItem.bookingId },
          data: { statusId: await this.ops.idOf('BOOKING_STATUS', 'BOARDED') },
        });
      }
    });
    return this.view(await this.find(ticketNo));
  }

  private async find(ticketNo: string): Promise<TicketRow> {
    const row = await this.db.ticket.findUnique({
      where: { ticketNo },
      select: TICKET_SELECT,
    });
    if (!row) {
      throw new NotFoundException(`Ticket ${ticketNo} not found`);
    }
    return row;
  }

  private signatureOk(row: TicketRow): boolean {
    if (!row.qrCodePayload || !row.qrSignature) {
      return false;
    }
    const opened = this.signer.open(row.qrCodePayload, row.qrSignature);
    return opened !== null && opened.tn === row.ticketNo;
  }

  private view(row: TicketRow) {
    const signatureValid = this.signatureOk(row);
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      booking_item_id: Number(row.bookingItemId),
      ticket_no: row.ticketNo,
      qr_code_payload: row.qrCodePayload,
      qr_signature: row.qrSignature,
      status: row.status.code,
      issued_at: row.issuedAt?.toISOString() ?? null,
      signature_valid: signatureValid,
      valid_for_boarding:
        signatureValid &&
        row.status.code === 'ISSUED' &&
        row.bookingItem.status.code === 'ACTIVE' &&
        row.bookingItem.booking.status.code === 'CONFIRMED',
      trip_code: row.bookingItem.trip?.tripCode ?? null,
      departure_date:
        row.bookingItem.trip?.departureDate?.toISOString().slice(0, 10) ?? null,
      seat_label: row.bookingItem.tripUnit?.unitLabel ?? null,
    };
  }
}
