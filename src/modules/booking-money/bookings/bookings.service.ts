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
import {
  DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
  OperationsAccessService,
  type Caller,
} from '../../operations-allocation/common/operations-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  idempotencyKeySchema,
  type BookingListQuery,
  type CreateBookingDto,
} from '../dto/booking.dto.js';
import { tripSellable } from '../payments/payment-rules.js';
import {
  bookingRef,
  matchSeats,
  promoDiscount,
  seatKey,
} from './booking-pricing.js';

const IDEMPOTENCY_HOURS = 24;

export const BOOKING_SELECT = {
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

const ITEM_SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  tripId: true,
  tripUnitId: true,
  travelerId: true,
  ancillaryId: true,
  legNo: true,
  unitPrice: true,
  quantity: true,
  totalAmount: true,
  itemType: { select: { code: true } },
  status: { select: { code: true } },
} satisfies Prisma.BookingItemSelect;

export const PRICE_LINE_SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  bookingItemId: true,
  ruleId: true,
  rate: true,
  baseAmount: true,
  taxAmount: true,
  totalAmount: true,
  componentType: { select: { code: true } },
} satisfies Prisma.BookingPriceLineSelect;

export const TRAVELER_SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  name: true,
  dateOfBirth: true,
  seatLabel: true,
  type: { select: { code: true } },
  gender: { select: { code: true } },
  nationality: { select: { code: true } },
} satisfies Prisma.TravelerSelect;

export const TICKET_SELECT = {
  id: true,
  tenantId: true,
  bookingItemId: true,
  ticketNo: true,
  qrCodePayload: true,
  qrSignature: true,
  issuedAt: true,
  status: { select: { code: true } },
} satisfies Prisma.TicketSelect;

export const PAYMENT_SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  gatewayTxnId: true,
  amount: true,
  idempotencyKey: true,
  paymentMethod: { select: { code: true } },
  gatewayProvider: { select: { code: true } },
  currency: { select: { code: true } },
  status: { select: { code: true } },
} satisfies Prisma.PaymentSelect;

type BookingRow = Prisma.BookingGetPayload<{ select: typeof BOOKING_SELECT }>;
type ItemRow = Prisma.BookingItemGetPayload<{ select: typeof ITEM_SELECT }>;
type PriceLineRow = Prisma.BookingPriceLineGetPayload<{
  select: typeof PRICE_LINE_SELECT;
}>;

const SORT_FIELDS = {
  id: 'id',
  created_at: 'createdAt',
  total_amount: 'totalAmount',
  booking_ref: 'bookingRef',
};

export interface CreateBookingResult {
  booking: ReturnType<typeof toBooking>;
  items: ReturnType<typeof toItem>[];
  price_lines: ReturnType<typeof toPriceLine>[];
}

@Injectable()
export class BookingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
  ) {}

  /** A customer's own bookings, or the tenant's bookings for staff. */
  async list(
    user: AuthUser | CustomerPrincipal | undefined,
    query: BookingListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'booking.read',
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'desc',
    });
    const where: Prisma.BookingWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(caller.kind === 'customer'
        ? { customerProfileId: caller.profileId }
        : query.customer_profile_id !== undefined && {
            customerProfileId: BigInt(query.customer_profile_id),
          }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
      ...(query.q && {
        bookingRef: { contains: query.q, mode: 'insensitive' },
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.booking.findMany({
        where,
        select: {
          ...BOOKING_SELECT,
          bookingItems: {
            select: { tickets: { select: { ticketNo: true } } },
            orderBy: { id: 'asc' },
          },
        },
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.booking.count({ where }),
    ]);
    const data = rows.map((row) => ({
      ...toBooking(row),
      ticket_nos: row.bookingItems.flatMap((item) =>
        item.tickets.map((ticket) => ticket.ticketNo),
      ),
    }));
    return paginated(data, total, page, limit);
  }

  /** One booking with its travelers, items, tickets and payments. */
  async get(
    user: AuthUser | CustomerPrincipal | undefined,
    id: number,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'booking.read',
      tenantHeader,
      false,
    );
    const row = await this.db.booking.findFirst({
      where: {
        id: BigInt(id),
        ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
        ...(caller.kind === 'customer' && {
          customerProfileId: caller.profileId,
        }),
      },
      select: {
        ...BOOKING_SELECT,
        travelers: { select: TRAVELER_SELECT, orderBy: { id: 'asc' } },
        bookingItems: { select: ITEM_SELECT, orderBy: { id: 'asc' } },
        payments: { select: PAYMENT_SELECT, orderBy: { id: 'asc' } },
      },
    });
    if (!row) {
      throw new NotFoundException(`Booking ${id} not found`);
    }
    const tickets = await this.db.ticket.findMany({
      where: { bookingItem: { bookingId: row.id } },
      select: TICKET_SELECT,
      orderBy: { id: 'asc' },
    });
    return {
      booking: toBooking(row),
      travelers: row.travelers.map(toTraveler),
      items: row.bookingItems.map(toItem),
      tickets: tickets.map(toTicket),
      payments: row.payments.map(toPayment),
    };
  }

  /**
   * Turns an ACTIVE hold into a booking: one SEAT item and BASE price line per
   * held seat at its locked price, an optional promo discount line, the
   * travelers, and the hold's time spans moved onto the items. The hold becomes
   * CONVERTED; the seats stay held until payment. A booking left unpaid past
   * `BOOKING_PAYMENT_TTL_MINUTES` expires and frees its seats. The same
   * `Idempotency-Key` from the same caller replays the first response.
   */
  async create(
    user: AuthUser | CustomerPrincipal | undefined,
    dto: CreateBookingDto,
    idempotencyKey: string | undefined,
    tenantHeader?: string,
  ): Promise<CreateBookingResult> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new BadRequestException(
        'Idempotency-Key header is required (8 to 50 characters)',
      );
    }
    const caller = await this.ops.resolveCaller(
      user,
      'booking.create',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const holdId = BigInt(dto.hold_id);

    const found = await this.db.hold.findFirst({
      where: { id: holdId, tenantId },
      select: { id: true, tripId: true, profileId: true },
    });
    if (
      !found ||
      (caller.kind === 'customer' && found.profileId !== caller.profileId)
    ) {
      throw new NotFoundException(`Hold ${dto.hold_id} not found`);
    }

    await Promise.all([
      this.ops.assertLookups(
        dto.travelers.map((t) => t.type_id),
        'TRAVELER_TYPE',
        'type_id',
      ),
      this.ops.assertLookups(
        dto.travelers.map((t) => t.gender_id),
        'GENDER',
        'gender_id',
      ),
      this.ops.assertLookups(
        dto.travelers.map((t) => t.nationality_id),
        'COUNTRY',
        'nationality_id',
      ),
    ]);

    const [
      channelId,
      heldStatusId,
      convertedId,
      activeHoldId,
      seatTypeId,
      itemActiveId,
      baseId,
      discountId,
      bookingSpanId,
    ] = await Promise.all([
      this.ops.idOf('SALES_CHANNEL', caller.channelCode, 'channel'),
      this.ops.idOf('BOOKING_STATUS', 'HELD'),
      this.ops.idOf('HOLD_STATUS', 'CONVERTED'),
      this.ops.idOf('HOLD_STATUS', 'ACTIVE'),
      this.ops.idOf('BOOKING_ITEM_TYPE', 'SEAT', 'item type'),
      this.ops.idOf('BOOKING_ITEM_STATUS', 'ACTIVE'),
      this.ops.idOf('PRICE_COMPONENT_TYPE', 'BASE', 'component type'),
      this.ops.idOf('PRICE_COMPONENT_TYPE', 'DISCOUNT', 'component type'),
      this.ops.idOf('SPAN_TYPE', 'BOOKING', 'span type'),
    ]);
    const owner =
      caller.kind === 'customer'
        ? `c${caller.profileId}`
        : `s${caller.staffId}`;
    const storeKey = `booking:${owner}:${key.data}`;

    return this.db.$transaction(
      async (tx) => {
        await this.ops.lock(tx, `idem:${tenantId}:${storeKey}`);
        const saved = await tx.idempotencyKey.findUnique({
          where: { tenantId_key: { tenantId, key: storeKey } },
        });
        if (saved && (!saved.expiresAt || saved.expiresAt > new Date())) {
          const replay = saved.responseBody as unknown as CreateBookingResult;
          const heldUnits = await tx.holdItem.findMany({
            where: { holdId },
            select: { tripUnitId: true },
          });
          const want = heldUnits
            .map((h) => Number(h.tripUnitId))
            .sort((a, b) => a - b);
          const got = replay.items
            .map((i) => i.trip_unit_id ?? 0)
            .sort((a, b) => a - b);
          if (
            want.length !== got.length ||
            want.some((id, i) => id !== got[i])
          ) {
            throw new UnprocessableEntityException(
              'This Idempotency-Key was already used for a different booking request',
            );
          }
          return replay;
        }

        await this.ops.lockTrip(tx, found.tripId);
        await this.ops.expireHolds(tx, found.tripId);

        // A hold outlives a trip that stops selling (closed, boarding, gone).
        const trip = await tx.trip.findUniqueOrThrow({
          where: { id: found.tripId },
          select: {
            status: { select: { code: true } },
            tripStops: {
              select: { scheduledDep: true },
              orderBy: { seq: 'asc' },
              take: 1,
            },
          },
        });
        if (
          !tripSellable(
            trip.status.code,
            trip.tripStops[0]?.scheduledDep ?? null,
            new Date(),
          )
        ) {
          throw new ConflictException(
            `Trip is ${trip.status.code} or has departed; it can no longer be booked`,
          );
        }

        const hold = await tx.hold.findUniqueOrThrow({
          where: { id: holdId },
          select: {
            id: true,
            statusId: true,
            expiresAt: true,
            profileId: true,
            staffUserId: true,
            branchId: true,
            agentId: true,
            holdItems: {
              select: {
                tripUnitId: true,
                lockedPrice: true,
                currencyId: true,
                tripUnit: { select: { unitLabel: true } },
              },
              orderBy: { tripUnitId: 'asc' },
            },
          },
        });
        if (hold.statusId !== activeHoldId) {
          throw new ConflictException(
            'Hold is no longer active (expired, released or already booked)',
          );
        }
        if (hold.expiresAt && hold.expiresAt <= new Date()) {
          throw new ConflictException('Hold has expired');
        }

        const labels = hold.holdItems.map((i) => i.tripUnit.unitLabel);
        const seats = matchSeats(
          labels,
          dto.travelers.map((t) => t.seat_label),
        );
        if (
          seats.missing.length + seats.unknown.length + seats.duplicate.length >
          0
        ) {
          const parts = [
            seats.missing.length &&
              `no traveler for ${seats.missing.join(', ')}`,
            seats.unknown.length && `not held: ${seats.unknown.join(', ')}`,
            seats.duplicate.length &&
              `more than one traveler on ${seats.duplicate.join(', ')}`,
          ].filter(Boolean);
          throw new UnprocessableEntityException(
            `Travelers must match the held seats exactly (${parts.join('; ')})`,
          );
        }
        const currencies = new Set(hold.holdItems.map((i) => i.currencyId));
        if (currencies.size !== 1) {
          throw new UnprocessableEntityException(
            'Held seats must all be priced in one currency',
          );
        }
        const currencyId = hold.holdItems[0]!.currencyId;
        const cart = hold.holdItems.reduce(
          (sum, i) => sum + Number(i.lockedPrice),
          0,
        );

        const promo = dto.promo_code
          ? await this.resolvePromo(tx, tenantId, dto.promo_code, cart, hold)
          : null;
        const discount = promo?.discount ?? 0;

        const ref = await this.freshRef(tx);
        const booking = await tx.booking.create({
          data: {
            tenantId,
            customerProfileId: hold.profileId,
            branchId: hold.branchId,
            agentId: hold.agentId,
            soldBy: hold.staffUserId,
            bookingRef: ref,
            salesChannelId: channelId,
            statusId: heldStatusId,
            totalAmount: BigInt(cart - discount),
            currencyId,
            exchangeRate: new Prisma.Decimal(1),
            policyVersion: 1,
            ruleVersions: {},
            notes: dto.notes ?? null,
          },
          select: { id: true },
        });

        const travelerBySeat = new Map<string, bigint>();
        for (const t of dto.travelers) {
          const row = await tx.traveler.create({
            data: {
              tenantId,
              bookingId: booking.id,
              typeId: BigInt(t.type_id),
              name: t.name,
              genderId: BigInt(t.gender_id),
              dateOfBirth: t.date_of_birth
                ? new Date(`${t.date_of_birth}T00:00:00Z`)
                : null,
              nationalityId: BigInt(t.nationality_id),
              seatLabel: t.seat_label,
            },
            select: { id: true },
          });
          travelerBySeat.set(seatKey(t.seat_label), row.id);
        }

        for (const h of hold.holdItems) {
          const price = h.lockedPrice;
          const item = await tx.bookingItem.create({
            data: {
              tenantId,
              bookingId: booking.id,
              tripId: found.tripId,
              tripUnitId: h.tripUnitId,
              travelerId: travelerBySeat.get(seatKey(h.tripUnit.unitLabel))!,
              itemTypeId: seatTypeId,
              legNo: 1,
              unitPrice: price,
              quantity: 1,
              totalAmount: price,
              statusId: itemActiveId,
            },
            select: { id: true },
          });
          await tx.bookingPriceLine.create({
            data: {
              tenantId,
              bookingId: booking.id,
              bookingItemId: item.id,
              componentTypeId: baseId,
              rate: new Prisma.Decimal(0),
              baseAmount: price,
              taxAmount: 0n,
              totalAmount: price,
            },
          });
          await tx.unitSpan.updateMany({
            where: { holdId, tripUnitId: h.tripUnitId },
            data: {
              holdId: null,
              bookingItemId: item.id,
              spanTypeId: bookingSpanId,
            },
          });
        }

        if (promo && discount > 0) {
          await tx.bookingPriceLine.create({
            data: {
              tenantId,
              bookingId: booking.id,
              componentTypeId: discountId,
              rate: promo.rate,
              baseAmount: BigInt(-discount),
              taxAmount: 0n,
              totalAmount: BigInt(-discount),
            },
          });
          await tx.promoRedemption.create({
            data: {
              tenantId,
              promoId: promo.id,
              bookingId: booking.id,
              profileId: hold.profileId!,
              discountApplied: BigInt(discount),
            },
          });
        }

        await tx.hold.update({
          where: { id: holdId },
          data: { statusId: convertedId },
        });

        const [bookingRow, items, priceLines] = await Promise.all([
          tx.booking.findUniqueOrThrow({
            where: { id: booking.id },
            select: BOOKING_SELECT,
          }),
          tx.bookingItem.findMany({
            where: { bookingId: booking.id },
            select: ITEM_SELECT,
            orderBy: { id: 'asc' },
          }),
          tx.bookingPriceLine.findMany({
            where: { bookingId: booking.id },
            select: PRICE_LINE_SELECT,
            orderBy: { id: 'asc' },
          }),
        ]);
        const result: CreateBookingResult = {
          booking: toBooking(bookingRow),
          items: items.map(toItem),
          price_lines: priceLines.map(toPriceLine),
        };
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_HOURS * 3_600_000);
        await tx.idempotencyKey.upsert({
          where: { tenantId_key: { tenantId, key: storeKey } },
          create: {
            tenantId,
            key: storeKey,
            responseStatus: 201,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
          update: {
            responseStatus: 201,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
        });
        await this.audit(tx, caller, tenantId, booking.id, {
          hold_id: dto.hold_id,
          booking_ref: ref,
          total_amount: cart - discount,
        });
        return result;
      },
      { timeout: 30_000 },
    );
  }

  private async audit(
    tx: Prisma.TransactionClient,
    caller: Caller,
    tenantId: bigint,
    bookingId: bigint,
    diff: Prisma.InputJsonValue,
  ) {
    if (caller.kind !== 'staff') {
      return;
    }
    await this.access.audit(tx, {
      tenantId,
      actorId: caller.staffId.toString(),
      action: 'CREATE',
      entity: 'BOOKING',
      entityId: bookingId,
      diff,
    });
  }

  /** A booking reference no other booking has. */
  private async freshRef(tx: Prisma.TransactionClient): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const ref = bookingRef(new Date());
      const clash = await tx.booking.findUnique({
        where: { bookingRef: ref },
        select: { id: true },
      });
      if (!clash) {
        return ref;
      }
    }
    throw new ConflictException('Could not allocate a booking reference');
  }

  /** The promo for `code` and the discount it gives on `cart`; 422 if it cannot apply. */
  private async resolvePromo(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    code: string,
    cart: number,
    hold: { profileId: bigint | null },
  ) {
    if (hold.profileId === null) {
      throw new UnprocessableEntityException(
        'A promo code needs a booking for a customer profile',
      );
    }
    const promo = await tx.promo.findFirst({
      where: { tenantId, code: { equals: code, mode: 'insensitive' } },
      select: {
        id: true,
        discountValue: true,
        minCartAmount: true,
        maxDiscount: true,
        maxRedemptions: true,
        startAt: true,
        endAt: true,
        discountType: { select: { code: true } },
      },
    });
    const now = new Date();
    if (
      !promo ||
      (promo.startAt && promo.startAt > now) ||
      (promo.endAt && promo.endAt < now)
    ) {
      throw new UnprocessableEntityException(`Promo code ${code} is not valid`);
    }
    if (cart < Number(promo.minCartAmount)) {
      throw new UnprocessableEntityException(
        `Promo code ${code} needs a minimum of ${promo.minCartAmount}`,
      );
    }
    const type = promo.discountType.code;
    if (type !== 'PERCENT' && type !== 'FLAT') {
      throw new UnprocessableEntityException(
        `Promo code ${code} cannot be applied at booking time`,
      );
    }
    // Bookings on different trips do not share a trip lock.
    await this.ops.lock(tx, `promo:${promo.id}`);
    if (promo.maxRedemptions !== null) {
      const ttl = await this.ops.numberSetting(
        tenantId,
        'BOOKING_PAYMENT_TTL_MINUTES',
        DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
      );
      // Abandoned and cancelled bookings must not use up the cap.
      const total = await tx.promoRedemption.count({
        where: {
          promoId: promo.id,
          booking: {
            OR: [
              { status: { code: { notIn: ['HELD', 'CANCELLED', 'EXPIRED'] } } },
              {
                status: { code: 'HELD' },
                createdAt: { gt: new Date(Date.now() - ttl * 60_000) },
              },
            ],
          },
        },
      });
      if (total >= promo.maxRedemptions) {
        throw new UnprocessableEntityException(
          `Promo code ${code} has been fully used`,
        );
      }
    }
    const used = await tx.promoRedemption.count({
      where: { promoId: promo.id, profileId: hold.profileId },
    });
    if (used > 0) {
      throw new UnprocessableEntityException(
        `Promo code ${code} was already used`,
      );
    }
    const value = Number(promo.discountValue);
    return {
      id: promo.id,
      rate: type === 'PERCENT' ? promo.discountValue : new Prisma.Decimal(0),
      discount: promoDiscount(type, value, cart, Number(promo.maxDiscount)),
    };
  }
}

export function toBooking(r: BookingRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    customer_profile_id:
      r.customerProfileId === null ? null : Number(r.customerProfileId),
    branch_id: r.branchId === null ? null : Number(r.branchId),
    agent_id: r.agentId === null ? null : Number(r.agentId),
    sold_by: r.soldBy === null ? null : Number(r.soldBy),
    booking_ref: r.bookingRef,
    sales_channel: r.salesChannel.code,
    status: r.status.code,
    total_amount: Number(r.totalAmount),
    currency: r.currency.code,
    exchange_rate: Number(r.exchangeRate),
    policy_version: r.policyVersion,
    rule_versions: r.ruleVersions ?? {},
    notes: r.notes,
    created_at: r.createdAt.toISOString(),
  };
}

export function toTraveler(
  t: Prisma.TravelerGetPayload<{ select: typeof TRAVELER_SELECT }>,
) {
  return {
    id: Number(t.id),
    tenant_id: Number(t.tenantId),
    booking_id: Number(t.bookingId),
    type: t.type.code,
    name: t.name,
    gender: t.gender.code,
    date_of_birth: t.dateOfBirth?.toISOString().slice(0, 10) ?? null,
    nationality: t.nationality.code,
    seat_label: t.seatLabel,
  };
}

export function toTicket(
  t: Prisma.TicketGetPayload<{ select: typeof TICKET_SELECT }>,
) {
  return {
    id: Number(t.id),
    tenant_id: Number(t.tenantId),
    booking_item_id: Number(t.bookingItemId),
    ticket_no: t.ticketNo,
    qr_code_payload: t.qrCodePayload,
    qr_signature: t.qrSignature,
    status: t.status.code,
    issued_at: t.issuedAt?.toISOString() ?? null,
  };
}

export function toPayment(
  p: Prisma.PaymentGetPayload<{ select: typeof PAYMENT_SELECT }>,
) {
  return {
    id: Number(p.id),
    tenant_id: Number(p.tenantId),
    booking_id: Number(p.bookingId),
    payment_method: p.paymentMethod.code,
    gateway_provider: p.gatewayProvider.code,
    gateway_txn_id: p.gatewayTxnId,
    amount: Number(p.amount),
    currency: p.currency.code,
    status: p.status.code,
    idempotency_key: p.idempotencyKey,
  };
}

export function toItem(r: ItemRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    booking_id: Number(r.bookingId),
    trip_id: r.tripId === null ? null : Number(r.tripId),
    trip_unit_id: r.tripUnitId === null ? null : Number(r.tripUnitId),
    traveler_id: r.travelerId === null ? null : Number(r.travelerId),
    ancillary_id: r.ancillaryId === null ? null : Number(r.ancillaryId),
    item_type: r.itemType.code,
    leg_no: r.legNo,
    unit_price: Number(r.unitPrice),
    quantity: r.quantity,
    total_amount: Number(r.totalAmount),
    status: r.status.code,
  };
}

export function toPriceLine(r: PriceLineRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    booking_id: Number(r.bookingId),
    booking_item_id: r.bookingItemId === null ? null : Number(r.bookingItemId),
    rule_id: r.ruleId === null ? null : Number(r.ruleId),
    component_type: r.componentType.code,
    rate: Number(r.rate),
    base_amount: Number(r.baseAmount),
    tax_amount: Number(r.taxAmount),
    total_amount: Number(r.totalAmount),
  };
}
