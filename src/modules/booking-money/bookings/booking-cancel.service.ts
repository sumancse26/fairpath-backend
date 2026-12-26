import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import { PRE_DEPARTURE_STATUSES } from '../../operations-allocation/trips/trip-status.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { refundLedger } from '../common/ledger.js';
import { LedgerService } from '../common/ledger.service.js';
import { RefundSender } from '../refunds/refund-sender.service.js';
import {
  deductionOf,
  itemPaid,
  pickRefundRule,
  refundOf,
  type RefundRule,
} from '../common/refund-policy.js';
import {
  idempotencyKeySchema,
  type CancelBookingDto,
} from '../dto/booking.dto.js';
import { cancelsEveryItem } from './booking-pricing.js';
import { toBooking } from './bookings.service.js';

const IDEMPOTENCY_HOURS = 24;

const BOOKING_SELECT = {
  id: true,
  tenantId: true,
  customerProfileId: true,
  branchId: true,
  agentId: true,
  soldBy: true,
  bookingRef: true,
  totalAmount: true,
  exchangeRate: true,
  policyVersion: true,
  ruleVersions: true,
  notes: true,
  createdAt: true,
  salesChannel: { select: { code: true } },
  status: { select: { code: true } },
  currency: { select: { code: true } },
} satisfies Prisma.BookingSelect;

export interface CancelResult {
  booking: ReturnType<typeof toBooking>;
  refund: {
    id: number;
    tenant_id: number;
    booking_id: number;
    payment_id: number;
    approved_by: number | null;
    amount: number;
    reason: string | null;
    status: string;
  } | null;
}

@Injectable()
export class BookingCancelService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundSender,
  ) {}

  /**
   * Cancels a whole booking or some of its items. An unpaid (HELD) booking
   * just frees its seats. A paid one is refunded from the REFUND rule slab for
   * the time left before departure; the refund goes back by
   * the original method. Wallet and cash refunds are `PROCESSED` at once; a
   * gateway refund is recorded as `REQUESTED`, sent after the commit, and
   * stays that way if the provider does not confirm it. The same `Idempotency-Key`
   * replays the first response.
   */
  async cancel(
    user: AuthUser | CustomerPrincipal | undefined,
    id: number,
    dto: CancelBookingDto,
    idempotencyKey: string | undefined,
    tenantHeader?: string,
  ): Promise<CancelResult> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new BadRequestException(
        'Idempotency-Key header is required (8 to 50 characters)',
      );
    }
    const caller = await this.ops.resolveCaller(
      user,
      'booking.cancel',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const bookingId = BigInt(id);

    const found = await this.db.booking.findFirst({
      where: {
        id: bookingId,
        tenantId,
        ...(caller.kind === 'customer' && {
          customerProfileId: caller.profileId,
        }),
      },
      select: { id: true, bookingItems: { select: { tripId: true } } },
    });
    if (!found) {
      throw new NotFoundException(`Booking ${id} not found`);
    }
    const tripIds = [
      ...new Set(
        found.bookingItems.flatMap((i) =>
          i.tripId === null ? [] : [i.tripId],
        ),
      ),
    ].sort((a, b) => (a < b ? -1 : 1));

    const owner =
      caller.kind === 'customer'
        ? `c${caller.profileId}`
        : `s${caller.staffId}`;
    const storeKey = `cancel:${owner}:${id}:${key.data}`;

    const [
      itemActiveId,
      itemCancelledId,
      itemRefundedId,
      itemBoardedId,
      bookingBoardedId,
      bookingCancelledId,
      bookingRefundedId,
      voidId,
      issuedId,
      refundProcessedId,
    ] = await Promise.all([
      this.ops.idOf('BOOKING_ITEM_STATUS', 'ACTIVE'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'CANCELLED'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'REFUNDED'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'BOARDED'),
      this.ops.idOf('BOOKING_STATUS', 'BOARDED'),
      this.ops.idOf('BOOKING_STATUS', 'CANCELLED'),
      this.ops.idOf('BOOKING_STATUS', 'REFUNDED'),
      this.ops.idOf('TICKET_STATUS', 'VOID'),
      this.ops.idOf('TICKET_STATUS', 'ISSUED'),
      this.ops.idOf('REFUND_STATUS', 'PROCESSED'),
    ]);

    let viaGateway = false;
    let toSend = null as GatewayRefund | null;
    const result = await this.db.$transaction(
      async (tx) => {
        await this.ops.lock(tx, `idem:${tenantId}:${storeKey}`);
        const saved = await tx.idempotencyKey.findUnique({
          where: { tenantId_key: { tenantId, key: storeKey } },
        });
        if (saved && (!saved.expiresAt || saved.expiresAt > new Date())) {
          const { _request, ...replay } =
            saved.responseBody as unknown as CancelResult & {
              _request?: { item_ids: number[] | null };
            };
          if (
            _request &&
            requestKey(_request.item_ids) !== requestKey(dto.item_ids ?? null)
          ) {
            throw new UnprocessableEntityException(
              'This Idempotency-Key was already used for a different cancellation',
            );
          }
          return replay;
        }

        await this.ops.lock(tx, `booking-pay:${bookingId}`);
        for (const tripId of tripIds) {
          await this.ops.lockTrip(tx, tripId);
        }

        const booking = await tx.booking.findUniqueOrThrow({
          where: { id: bookingId },
          select: {
            id: true,
            totalAmount: true,
            status: { select: { code: true } },
            bookingItems: {
              select: {
                id: true,
                tripId: true,
                tripUnitId: true,
                totalAmount: true,
                statusId: true,
                trip: {
                  select: {
                    tenantId: true,
                    productTypeId: true,
                    departureDate: true,
                    status: { select: { code: true } },
                    tripStops: {
                      select: { scheduledDep: true },
                      orderBy: { seq: 'asc' },
                      take: 1,
                    },
                  },
                },
              },
              orderBy: { id: 'asc' },
            },
            bookingPriceLines: {
              select: {
                bookingItemId: true,
                taxAmount: true,
                totalAmount: true,
                componentType: { select: { code: true } },
              },
            },
          },
        });
        const status = booking.status.code;
        if (status !== 'HELD' && status !== 'CONFIRMED') {
          throw new ConflictException(
            `A ${status} booking cannot be cancelled`,
          );
        }

        const active = booking.bookingItems.filter(
          (i) => i.statusId === itemActiveId,
        );
        const chosen = dto.item_ids
          ? dto.item_ids.map(BigInt)
          : active.map((i) => i.id);
        const picked = active.filter((i) => chosen.includes(i.id));
        const bad = chosen.filter((c) => !picked.some((i) => i.id === c));
        if (bad.length > 0) {
          throw new UnprocessableEntityException(
            `Items cannot be cancelled (unknown, boarded or already cancelled): ${bad.join(', ')}`,
          );
        }
        if (picked.length === 0) {
          throw new ConflictException('There is nothing left to cancel');
        }
        const unpaid = status === 'HELD';
        if (
          unpaid &&
          !cancelsEveryItem(
            active.map((i) => i.id),
            pickedIds(picked),
          )
        ) {
          throw new UnprocessableEntityException(
            'An unpaid booking can only be cancelled as a whole',
          );
        }
        for (const item of picked) {
          if (item.trip && !isCancellableTrip(item.trip.status.code)) {
            throw new ConflictException(
              `Trip is ${item.trip.status.code}; the booking can no longer be cancelled`,
            );
          }
        }

        const counts = new Map<bigint, number>();
        for (const item of picked) {
          if (item.tripUnitId !== null) {
            counts.set(item.tripUnitId, (counts.get(item.tripUnitId) ?? 0) + 1);
          }
        }
        const pickedIdList = pickedIds(picked);
        if (unpaid) {
          await this.ops.releaseHeldUnits(tx, counts);
          // Nothing was paid: the promo goes back to the customer, and no open
          // checkout may still charge for the booking.
          await tx.promoRedemption.deleteMany({ where: { bookingId } });
          await tx.payment.updateMany({
            where: {
              bookingId,
              status: { code: { in: ['INITIATED', 'PENDING'] } },
            },
            data: {
              statusId: await this.ops.idOf('PAYMENT_STATUS', 'CANCELLED'),
            },
          });
        } else {
          await this.ops.releaseSoldUnits(tx, counts);
        }
        await tx.unitSpan.deleteMany({
          where: { bookingItemId: { in: pickedIdList } },
        });
        await tx.ticket.updateMany({
          where: { bookingItemId: { in: pickedIdList }, statusId: issuedId },
          data: { statusId: voidId },
        });

        // ---- refund
        let refundRow: CancelResult['refund'] = null;
        let refundTotal = 0;
        const refundByItem = new Map<bigint, number>();
        let reasonNote = '';
        let pendingPayBack: Parameters<typeof this.payBack>[1] | null = null;
        if (!unpaid) {
          const payment = await tx.payment.findFirst({
            where: refundablePayment(bookingId),
            orderBy: { id: 'desc' },
            select: {
              id: true,
              amount: true,
              currencyId: true,
              paymentMethod: { select: { code: true } },
            },
          });
          if (!payment) {
            throw new ConflictException(
              'No captured payment found for this booking',
            );
          }
          const rules = await refundRules(tx, tenantId);
          const cart = booking.bookingItems.reduce(
            (s, i) => s + Number(i.totalAmount),
            0,
          );
          const discount = discountOf(booking.bookingPriceLines);
          let taxShare = 0;
          const notes = new Set<string>();
          for (const item of picked) {
            const { refund, percent, nonRefundable, hours } = quoteItem(
              item,
              { cart, discount },
              rules,
              tenantId,
            );
            refundByItem.set(item.id, refund);
            refundTotal += refund;
            const itemTax = booking.bookingPriceLines
              .filter((l) => l.bookingItemId === item.id)
              .reduce((s, l) => s + Number(l.taxAmount), 0);
            taxShare += Math.floor(
              (refund * itemTax) / Math.max(1, Number(item.totalAmount)),
            );
            notes.add(
              nonRefundable
                ? 'non-refundable fare'
                : `${percent}% deduction applied, ${Math.max(0, Math.floor(hours))}h before departure`,
            );
          }
          reasonNote = [...notes].join('; ');

          const refundedSoFar = await refundedAmount(tx, payment.id);
          const room = Number(payment.amount) - refundedSoFar;
          refundTotal = Math.min(refundTotal, Math.max(0, room));

          viaGateway = !['IN_APP_WALLET', 'COUNTER_CASH'].includes(
            payment.paymentMethod.code,
          );
          const sentLater = viaGateway && refundTotal > 0;
          const approvedBy = caller.kind === 'staff' ? caller.staffId : null;
          const created = await tx.refund.create({
            data: {
              tenantId,
              bookingId,
              paymentId: payment.id,
              approvedBy,
              amount: BigInt(refundTotal),
              reason: `${dto.reason?.trim() || 'Cancelled by request'} (${reasonNote})`,
              statusId: sentLater
                ? await this.ops.idOf('REFUND_STATUS', 'REQUESTED')
                : refundProcessedId,
            },
          });
          refundRow = {
            id: Number(created.id),
            tenant_id: Number(created.tenantId),
            booking_id: Number(created.bookingId),
            payment_id: Number(created.paymentId),
            approved_by:
              created.approvedBy === null ? null : Number(created.approvedBy),
            amount: Number(created.amount),
            reason: created.reason,
            status: sentLater ? 'REQUESTED' : 'PROCESSED',
          };

          if (refundTotal > 0) {
            pendingPayBack = {
              tenantId,
              payment,
              customerProfileId: await this.profileOf(tx, bookingId),
              amount: refundTotal,
            };
            await this.ledger.post(tx, {
              tenantId,
              currencyId: payment.currencyId,
              refType: 'REFUND',
              refId: created.id,
              lines: refundLedger({
                methodCode: payment.paymentMethod.code,
                refund: refundTotal,
                taxShare: Math.min(taxShare, refundTotal),
              }),
            });
            const total = refundedSoFar + refundTotal;
            await tx.payment.update({
              where: { id: payment.id },
              data: {
                statusId: await this.ops.idOf(
                  'PAYMENT_STATUS',
                  total >= Number(payment.amount)
                    ? 'REFUNDED'
                    : 'PARTIALLY_REFUNDED',
                ),
              },
            });
          }
        }

        for (const item of picked) {
          const refunded = (refundByItem.get(item.id) ?? 0) > 0;
          await tx.bookingItem.update({
            where: { id: item.id },
            data: { statusId: refunded ? itemRefundedId : itemCancelledId },
          });
        }
        // Boarded passengers keep the booking alive: it is only cancelled or
        // refunded once nobody is left on it, and BOARDED when everyone left
        // has boarded.
        const remaining = await tx.bookingItem.findMany({
          where: {
            bookingId,
            statusId: { in: [itemActiveId, itemBoardedId] },
          },
          select: { statusId: true },
        });
        if (remaining.length === 0) {
          await tx.booking.update({
            where: { id: bookingId },
            data: {
              statusId:
                refundTotal > 0 ? bookingRefundedId : bookingCancelledId,
            },
          });
        } else if (remaining.every((i) => i.statusId === itemBoardedId)) {
          await tx.booking.update({
            where: { id: bookingId },
            data: { statusId: bookingBoardedId },
          });
        }

        await this.ops.writeOutbox(tx, {
          tenantId,
          eventCode: 'BOOKING_CANCELLED',
          topicCode: 'BOOKING',
          payload: { booking_id: id, item_ids: pickedIdList.map(Number) },
        });
        if (refundRow && refundTotal > 0 && !viaGateway) {
          await this.ops.writeOutbox(tx, {
            tenantId,
            eventCode: 'REFUND_PROCESSED',
            topicCode: 'REFUND',
            payload: {
              booking_id: id,
              refund_id: refundRow.id,
              amount: refundTotal,
            },
          });
        }
        if (caller.kind === 'staff') {
          await this.access.audit(tx, {
            tenantId,
            actorId: caller.staffId.toString(),
            action: 'CANCEL',
            entity: 'BOOKING',
            entityId: bookingId,
            diff: {
              item_ids: pickedIdList.map(Number),
              refund: refundTotal,
              reason: dto.reason ?? null,
            } as Prisma.InputJsonValue,
          });
        }

        const result: CancelResult = {
          booking: toBooking(
            await tx.booking.findUniqueOrThrow({
              where: { id: bookingId },
              select: BOOKING_SELECT,
            }),
          ),
          refund: refundRow,
        };
        const stored = {
          ...result,
          _request: { item_ids: dto.item_ids ?? null },
        };
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_HOURS * 3_600_000);
        await tx.idempotencyKey.upsert({
          where: { tenantId_key: { tenantId, key: storeKey } },
          create: {
            tenantId,
            key: storeKey,
            responseStatus: 200,
            responseBody: stored as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
          update: {
            responseStatus: 200,
            responseBody: stored as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
        });
        if (pendingPayBack && !viaGateway) {
          await this.payBack(tx, pendingPayBack);
        }
        if (pendingPayBack && viaGateway && refundRow) {
          // Sent only after this commits, so a rollback cannot lose track of
          // money already returned.
          toSend = { tenantId, storeKey, refundId: refundRow.id };
        }
        return result;
      },
      { timeout: 30_000 },
    );

    if (toSend && result.refund) {
      // Left REQUESTED on any failure here; the refund job picks it up.
      const status = await this.refunds
        .send(BigInt(toSend.refundId))
        .catch(() => 'REQUESTED' as const);
      if (status !== 'REQUESTED') {
        result.refund.status = status;
        // A replay of this request should report the same.
        await this.db.idempotencyKey.update({
          where: {
            tenantId_key: { tenantId: toSend.tenantId, key: toSend.storeKey },
          },
          data: {
            responseBody: {
              ...result,
              _request: { item_ids: dto.item_ids ?? null },
            } as unknown as Prisma.InputJsonValue,
          },
        });
      }
    }
    return result;
  }

  /**
   * What cancelling the whole booking now would do, without changing anything.
   * Same rules as `cancel`; the amount holds only for the moment asked.
   */
  async preview(
    tenantId: bigint,
    bookingId: bigint,
  ): Promise<{ allowed: boolean; refund_amount: number }> {
    const no = { allowed: false, refund_amount: 0 };
    const activeId = await this.ops.idOf('BOOKING_ITEM_STATUS', 'ACTIVE');
    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, tenantId },
      select: {
        status: { select: { code: true } },
        bookingItems: {
          select: { statusId: true, ...QUOTE_ITEM_SELECT },
          orderBy: { id: 'asc' },
        },
        bookingPriceLines: {
          select: {
            totalAmount: true,
            componentType: { select: { code: true } },
          },
        },
      },
    });
    const status = booking?.status.code;
    if (!booking || (status !== 'HELD' && status !== 'CONFIRMED')) {
      return no;
    }
    const active = booking.bookingItems.filter((i) => i.statusId === activeId);
    if (
      active.length === 0 ||
      active.some((i) => i.trip && !isCancellableTrip(i.trip.status.code))
    ) {
      return no;
    }
    if (status === 'HELD') {
      return { allowed: true, refund_amount: 0 };
    }
    const payment = await this.db.payment.findFirst({
      where: refundablePayment(bookingId),
      orderBy: { id: 'desc' },
      select: { id: true, amount: true },
    });
    if (!payment) {
      return no;
    }
    const rules = await refundRules(this.db, tenantId);
    const amounts = {
      cart: booking.bookingItems.reduce((s, i) => s + Number(i.totalAmount), 0),
      discount: discountOf(booking.bookingPriceLines),
    };
    const total = active.reduce(
      (s, i) => s + quoteItem(i, amounts, rules, tenantId).refund,
      0,
    );
    const room =
      Number(payment.amount) - (await refundedAmount(this.db, payment.id));
    return { allowed: true, refund_amount: Math.min(total, Math.max(0, room)) };
  }

  private async profileOf(
    tx: Prisma.TransactionClient,
    bookingId: bigint,
  ): Promise<bigint | null> {
    const b = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { customerProfileId: true },
    });
    return b.customerProfileId;
  }

  /** Credits a wallet refund; counter cash is handed back in person. */
  private async payBack(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: bigint;
      payment: { paymentMethod: { code: string } };
      customerProfileId: bigint | null;
      amount: number;
    },
  ): Promise<void> {
    if (input.payment.paymentMethod.code === 'IN_APP_WALLET') {
      if (input.customerProfileId === null) {
        throw new UnprocessableEntityException('The wallet owner is unknown');
      }
      const credited = await tx.walletAccount.updateMany({
        where: { tenantId: input.tenantId, profileId: input.customerProfileId },
        data: { balance: { increment: BigInt(input.amount) } },
      });
      if (credited.count === 0) {
        await tx.walletAccount.create({
          data: {
            tenantId: input.tenantId,
            profileId: input.customerProfileId,
            balance: BigInt(input.amount),
          },
        });
      }
      return;
    }
  }
}

/**
 * The payment a cancellation refunds. A duplicate or late payment is left out:
 * it has its own refund to approve.
 */
export function refundablePayment(bookingId: bigint): Prisma.PaymentWhereInput {
  return {
    bookingId,
    status: { code: { in: ['CAPTURED', 'PARTIALLY_REFUNDED'] } },
    refunds: {
      none: {
        status: {
          code: { in: ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'] },
        },
      },
    },
  };
}

const QUOTE_ITEM_SELECT = {
  totalAmount: true,
  trip: {
    select: {
      productTypeId: true,
      departureDate: true,
      status: { select: { code: true } },
      tripStops: {
        select: { scheduledDep: true },
        orderBy: { seq: 'asc' },
        take: 1,
      },
    },
  },
} satisfies Prisma.BookingItemSelect;

type QuoteItem = Prisma.BookingItemGetPayload<{
  select: typeof QUOTE_ITEM_SELECT;
}>;

/**
 * A trip the operator cancelled can always be cancelled off (and is refunded in
 * full); otherwise only before departure.
 */
function isCancellableTrip(status: string): boolean {
  return status === 'CANCELLED' || PRE_DEPARTURE_STATUSES.has(status);
}

/** The active REFUND rules that may apply to this operator. */
async function refundRules(
  db: Prisma.TransactionClient,
  tenantId: bigint,
): Promise<RefundRule[]> {
  const rows = await db.rule.findMany({
    where: {
      ruleType: { code: 'REFUND' },
      isActive: true,
      OR: [{ tenantId }, { tenantId: null }],
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: new Date() } }] },
        { OR: [{ validTo: null }, { validTo: { gte: new Date() } }] },
      ],
    },
    select: {
      id: true,
      tenantId: true,
      productTypeId: true,
      priority: true,
      condition: true,
      action: true,
    },
  });
  return rows as RefundRule[];
}

function discountOf(
  lines: { totalAmount: unknown; componentType: { code: string } }[],
): number {
  return lines
    .filter((l) => l.componentType.code === 'DISCOUNT')
    .reduce((s, l) => s - Number(l.totalAmount), 0);
}

/** The refund of one item if it were cancelled now. */
function quoteItem(
  item: QuoteItem,
  amounts: { cart: number; discount: number },
  rules: RefundRule[],
  tenantId: bigint,
) {
  const departure =
    item.trip?.tripStops[0]?.scheduledDep ??
    (item.trip?.departureDate
      ? new Date(
          `${item.trip.departureDate.toISOString().slice(0, 10)}T00:00:00Z`,
        )
      : null);
  const hours = departure ? (departure.getTime() - Date.now()) / 3_600_000 : 0;
  // The operator cancelled the trip: the customer gets everything back.
  const rule =
    item.trip && item.trip.status.code !== 'CANCELLED'
      ? pickRefundRule(
          rules,
          { hours_before_departure: hours },
          tenantId,
          item.trip.productTypeId,
        )
      : null;
  const { percent, nonRefundable } = deductionOf(rule);
  const paid = itemPaid(
    Number(item.totalAmount),
    amounts.cart,
    amounts.discount,
  );
  return { refund: refundOf(paid, percent), percent, nonRefundable, hours };
}

/** Refunds still being sent, or failed and owed, use up room too. */
async function refundedAmount(
  db: Prisma.TransactionClient,
  paymentId: bigint,
): Promise<number> {
  const sum = await db.refund.aggregate({
    where: {
      paymentId,
      status: { code: { in: ['REQUESTED', 'PROCESSED', 'FAILED'] } },
    },
    _sum: { amount: true },
  });
  return Number(sum._sum.amount ?? 0n);
}

/** A refund to send to a provider once the cancellation has committed. */
interface GatewayRefund {
  tenantId: bigint;
  storeKey: string;
  refundId: number;
}

function pickedIds(items: { id: bigint }[]): bigint[] {
  return items.map((i) => i.id);
}

/** A cancellation request in comparable form: all items, or these ids. */
function requestKey(itemIds: number[] | null): string {
  return itemIds === null
    ? 'ALL'
    : [...new Set(itemIds)].sort((a, b) => a - b).join(',');
}
