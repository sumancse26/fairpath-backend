import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import {
  DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
  OperationsAccessService,
} from '../../operations-allocation/common/operations-access.service.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  GATEWAY_FOR_METHOD,
  IMMEDIATE_METHODS,
} from '../common/payment-gateway.js';
import { PaymentGateways } from '../gateways/payment-gateways.js';
import {
  idempotencyKeySchema,
  paymentWebhookSchema,
  type InitiatePaymentDto,
} from '../dto/booking.dto.js';
import { BkashCallbackService } from './bkash-callback.service.js';
import { PaymentCaptureService } from './payment-capture.service.js';
import { tripSellable, webhookAction } from './payment-rules.js';

const IDEMPOTENCY_HOURS = 24;

/** What a customer can pay with online. Nagad has no adapter yet. */
const ONLINE_METHODS = [
  'BKASH',
  'ROCKET',
  'CREDIT_CARD',
  'DEBIT_CARD',
  'NET_BANKING',
  'IN_APP_WALLET',
];

const PAYMENT_SELECT = {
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

type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

export interface InitiateResult {
  payment: ReturnType<typeof toPayment>;
  redirect_url: string | null;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly config: ConfigService,
    private readonly capture: PaymentCaptureService,
    private readonly gateways: PaymentGateways,
    private readonly bkashPayments: BkashCallbackService,
  ) {}

  async onlineMethods() {
    const rows = await this.db.lookupDtl.findMany({
      where: {
        isActive: true,
        code: { in: ONLINE_METHODS },
        lookupMst: { code: 'PAYMENT_METHOD' },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, code: true, label: true },
    });
    return rows.map((r) => ({
      id: Number(r.id),
      code: r.code,
      label: r.label,
    }));
  }

  /**
   * Starts a payment for a HELD booking. Gateway methods return a checkout
   * URL and complete through the signed webhook; counter cash and the in-app
   * wallet are captured on the spot. The same `Idempotency-Key` replays.
   */
  async initiate(
    user: AuthUser | CustomerPrincipal | undefined,
    dto: InitiatePaymentDto,
    idempotencyKey: string | undefined,
    tenantHeader?: string,
  ): Promise<InitiateResult> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new BadRequestException(
        'Idempotency-Key header is required (8 to 50 characters)',
      );
    }
    const caller = await this.ops.resolveCaller(
      user,
      'payment.capture',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    const method = await this.ops.assertLookup(
      dto.payment_method_id,
      'PAYMENT_METHOD',
      'payment_method_id',
    );
    if (method.code === 'AGENT_CREDIT') {
      throw new UnprocessableEntityException(
        'Agent credit payments are not supported yet',
      );
    }
    if (method.code === 'COUNTER_CASH' && caller.kind !== 'staff') {
      throw new ForbiddenException('Counter cash is taken by staff only');
    }

    const booking = await this.db.booking.findFirst({
      where: {
        id: BigInt(dto.booking_id),
        tenantId,
        ...(caller.kind === 'customer' && {
          customerProfileId: caller.profileId,
        }),
      },
      select: {
        id: true,
        bookingRef: true,
        totalAmount: true,
        currencyId: true,
        createdAt: true,
        customerProfileId: true,
        customerProfile: {
          select: {
            displayName: true,
            identity: { select: { email: true, phone: true } },
          },
        },
        currency: { select: { code: true } },
        status: { select: { code: true } },
        bookingItems: {
          where: { status: { code: 'ACTIVE' } },
          select: {
            trip: {
              select: {
                status: { select: { code: true } },
                tripStops: {
                  select: { scheduledDep: true },
                  orderBy: { seq: 'asc' },
                  take: 1,
                },
              },
            },
          },
        },
      },
    });
    if (!booking) {
      throw new NotFoundException(`Booking ${dto.booking_id} not found`);
    }
    const owner =
      caller.kind === 'customer'
        ? `c${caller.profileId}`
        : `s${caller.staffId}`;
    const storeKey = `payment:${owner}:${key.data}`;

    // A retry replays first: by now the booking may be CONFIRMED by this very
    // payment. The locked lookup in the transaction stays authoritative.
    const early = await this.db.idempotencyKey.findUnique({
      where: { tenantId_key: { tenantId, key: storeKey } },
    });
    if (early && (!early.expiresAt || early.expiresAt > new Date())) {
      return replayPayment(early.responseBody, dto.booking_id, method.code);
    }

    // Checked again under the lock below; this only avoids opening a gateway
    // checkout for a booking that cannot be paid.
    if (booking.status.code !== 'HELD') {
      throw new ConflictException(
        `Booking is ${booking.status.code}; only a HELD booking can be paid`,
      );
    }
    const now = new Date();
    const unsellable = booking.bookingItems.some(
      (i) =>
        i.trip &&
        !tripSellable(
          i.trip.status.code,
          i.trip.tripStops[0]?.scheduledDep ?? null,
          now,
        ),
    );
    if (unsellable) {
      throw new ConflictException(
        'A trip on this booking is no longer on sale (closed, cancelled or departed)',
      );
    }

    if (dto.return_url) {
      await this.assertOwnReturnUrl(dto.return_url, tenantId);
    }
    await this.bkashPayments.recheckPending(booking.id);

    // Nothing to collect (a promo covered it all): settle on the spot.
    const immediate =
      IMMEDIATE_METHODS.has(method.code) || booking.totalAmount === 0n;
    const gatewayCode = GATEWAY_FOR_METHOD[method.code] ?? 'MANUAL';
    const [gatewayId, initiatedId] = await Promise.all([
      this.ops.idOf('PAYMENT_GATEWAY', gatewayCode, 'gateway'),
      this.ops.idOf('PAYMENT_STATUS', 'INITIATED'),
    ]);
    const session = immediate
      ? null
      : await this.gateways.for(gatewayCode).createSession({
          bookingRef: booking.bookingRef,
          amount: Number(booking.totalAmount),
          currency: booking.currency.code,
          returnUrl: dto.return_url,
          customer: {
            name: booking.customerProfile?.displayName || 'Customer',
            email: booking.customerProfile?.identity.email ?? null,
            phone: booking.customerProfile?.identity.phone ?? null,
          },
          itemCount: Math.max(1, booking.bookingItems.length),
        });
    const gatewayTxnId =
      session?.gatewayTxnId ??
      `${method.code}-${randomBytes(6).toString('hex').toUpperCase()}`;

    const ttl = await this.ops.numberSetting(
      tenantId,
      'BOOKING_PAYMENT_TTL_MINUTES',
      DEFAULT_BOOKING_PAYMENT_TTL_MINUTES,
    );

    return this.db.$transaction(
      async (tx) => {
        await this.ops.lock(tx, `idem:${tenantId}:${storeKey}`);
        const saved = await tx.idempotencyKey.findUnique({
          where: { tenantId_key: { tenantId, key: storeKey } },
        });
        if (saved && (!saved.expiresAt || saved.expiresAt > new Date())) {
          return replayPayment(saved.responseBody, dto.booking_id, method.code);
        }

        await this.ops.lock(tx, `booking-pay:${booking.id}`);
        const current = await tx.booking.findUniqueOrThrow({
          where: { id: booking.id },
          select: { status: { select: { code: true } } },
        });
        if (current.status.code !== 'HELD') {
          throw new ConflictException(
            `Booking is ${current.status.code}; only a HELD booking can be paid`,
          );
        }
        if (booking.createdAt.getTime() + ttl * 60_000 <= Date.now()) {
          throw new ConflictException(
            'The payment window for this booking has passed',
          );
        }

        const cancelledId = await this.ops.idOf('PAYMENT_STATUS', 'CANCELLED');
        await tx.payment.updateMany({
          where: { bookingId: booking.id, status: { code: 'INITIATED' } },
          data: { statusId: cancelledId },
        });
        // One may have been claimed since the check above.
        const inFlight = await tx.payment.count({
          where: { bookingId: booking.id, status: { code: 'PENDING' } },
        });
        if (inFlight > 0) {
          throw new ConflictException(
            'An earlier payment is still being confirmed; try again shortly',
          );
        }

        const payment = await tx.payment.create({
          data: {
            tenantId,
            bookingId: booking.id,
            paymentMethodId: method.id,
            gatewayProviderId: gatewayId,
            gatewayTxnId,
            amount: booking.totalAmount,
            currencyId: booking.currencyId,
            statusId: initiatedId,
            idempotencyKey: key.data,
            returnUrl: dto.return_url,
            // SSLCommerz takes money without asking us, so look even if its
            // notification never arrives.
            nextCheckAt:
              !immediate &&
              gatewayCode === 'SSLCOMMERZ' &&
              this.gateways.isLive(gatewayCode)
                ? new Date(Date.now() + 5 * 60_000)
                : null,
          },
          select: { id: true },
        });

        if (method.code === 'IN_APP_WALLET') {
          if (booking.customerProfileId === null) {
            throw new UnprocessableEntityException(
              'The wallet needs a booking for a customer profile',
            );
          }
          const debited = await tx.walletAccount.updateMany({
            where: {
              tenantId,
              profileId: booking.customerProfileId,
              balance: { gte: booking.totalAmount },
            },
            data: { balance: { decrement: booking.totalAmount } },
          });
          if (debited.count === 0) {
            throw new UnprocessableEntityException(
              'Insufficient wallet balance',
            );
          }
        }
        if (immediate) {
          await this.capture.capture(tx, payment.id);
        }

        const row = await tx.payment.findUniqueOrThrow({
          where: { id: payment.id },
          select: PAYMENT_SELECT,
        });
        const result: InitiateResult = {
          payment: toPayment(row),
          redirect_url: session?.redirectUrl ?? null,
        };
        const expiresAt = new Date(Date.now() + IDEMPOTENCY_HOURS * 3_600_000);
        await tx.idempotencyKey.upsert({
          where: { tenantId_key: { tenantId, key: storeKey } },
          create: {
            tenantId,
            key: storeKey,
            responseStatus: 200,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
          update: {
            responseStatus: 200,
            responseBody: result as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
        });
        if (caller.kind === 'staff') {
          await this.access.audit(tx, {
            tenantId,
            actorId: caller.staffId.toString(),
            action: 'CREATE',
            entity: 'PAYMENT',
            entityId: payment.id,
            diff: {
              booking_id: dto.booking_id,
              method: method.code,
            } as Prisma.InputJsonValue,
          });
        }
        return result;
      },
      { timeout: 30_000 },
    );
  }

  /**
   * The gateway sends the payer's browser here, so only our own site or the
   * operator's verified domain: anything else would be a phishing redirect.
   */
  private async assertOwnReturnUrl(
    returnUrl: string,
    tenantId: bigint,
  ): Promise<void> {
    const url = new URL(returnUrl);
    const own = (
      this.config.get<string>('FRONTEND_URL') ||
      (this.config.get<string>('NODE_ENV') === 'production'
        ? ''
        : 'http://localhost:3000')
    )
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .some((value) => new URL(value).origin === url.origin);
    if (own) return;
    const domain =
      url.protocol === 'https:'
        ? await this.db.salesDomain.findFirst({
            where: {
              tenantId,
              isVerified: true,
              domainName: { equals: url.hostname, mode: 'insensitive' },
            },
            select: { id: true },
          })
        : null;
    if (!domain) {
      throw new UnprocessableEntityException(
        'return_url must be a page of this site',
      );
    }
  }

  /**
   * Signed server-to-server callback. The HMAC-SHA256 (hex) of the raw body,
   * keyed with `PAYMENT_WEBHOOK_SECRET`, must arrive in `X-Signature`. A repeat
   * of a processed callback is acknowledged without doing anything again.
   */
  async handleWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): Promise<{ status: 'RECEIVED' }> {
    const secret = this.config.get<string>('PAYMENT_WEBHOOK_SECRET');
    if (!secret) {
      throw new ServiceUnavailableException(
        'Payment webhooks are not configured',
      );
    }
    if (
      !rawBody ||
      !signature ||
      !this.validSignature(secret, rawBody, signature)
    ) {
      throw new ForbiddenException('Invalid signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Body is not valid JSON');
    }
    const parsed = paymentWebhookSchema.safeParse(json);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Invalid body',
      );
    }
    const body = parsed.data;

    const payment = await this.db.payment.findFirst({
      where: { gatewayTxnId: body.gateway_txn_id },
      select: {
        id: true,
        amount: true,
        currency: { select: { code: true } },
        status: { select: { code: true } },
        gatewayProvider: { select: { code: true } },
      },
    });
    if (!payment) {
      throw new NotFoundException('Unknown gateway transaction');
    }
    // Real providers confirm through their own callbacks only.
    if (this.gateways.isLive(payment.gatewayProvider.code)) {
      throw new ForbiddenException(
        'This payment is confirmed by its gateway, not this webhook',
      );
    }
    const action = webhookAction(payment.status.code, body.status);
    if (action === 'IGNORE') {
      return { status: 'RECEIVED' };
    }
    if (action === 'CAPTURE') {
      if (
        BigInt(body.amount) !== payment.amount ||
        (body.currency && body.currency.toUpperCase() !== payment.currency.code)
      ) {
        throw new BadRequestException(
          'Amount or currency does not match the payment',
        );
      }
      await this.db.$transaction((tx) => this.capture.capture(tx, payment.id), {
        timeout: 30_000,
      });
    } else {
      await this.db.$transaction(async (tx) => {
        await this.ops.lock(tx, `payment:${payment.id}`);
        await this.capture.fail(tx, payment.id);
      });
    }
    return { status: 'RECEIVED' };
  }

  private validSignature(secret: string, body: Buffer, given: string): boolean {
    const expected = createHmac('sha256', secret).update(body).digest();
    const actual = Buffer.from(given.trim(), 'hex');
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }
}

/** The saved response of an earlier call with this key; 422 if it was for another request. */
function replayPayment(
  body: Prisma.JsonValue,
  bookingId: number,
  methodCode: string,
): InitiateResult {
  const replay = body as unknown as InitiateResult;
  if (
    replay.payment.booking_id !== bookingId ||
    replay.payment.payment_method !== methodCode
  ) {
    throw new UnprocessableEntityException(
      'This Idempotency-Key was already used for a different payment request',
    );
  }
  return replay;
}

export function toPayment(r: PaymentRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    booking_id: Number(r.bookingId),
    payment_method: r.paymentMethod.code,
    gateway_provider: r.gatewayProvider.code,
    gateway_txn_id: r.gatewayTxnId,
    amount: Number(r.amount),
    currency: r.currency.code,
    status: r.status.code,
    idempotency_key: r.idempotencyKey,
  };
}
