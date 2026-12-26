import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadGatewayException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GatewayRejectedError,
  PaymentGateway,
  type GatewaySession,
  type RefundInput,
  type RefundOutcome,
  type RefundState,
  type RefundStatusInput,
  type SessionInput,
} from '../common/payment-gateway.js';
import {
  assertTaka,
  callbackUrl,
  requestJson,
  requireSetting,
  text,
  toMinor,
  toTaka,
} from './gateway-util.js';

const MIN_MINOR = 10_00;
const MAX_MINOR = 500_000_00;

/** What the order validation API says about a transaction. */
export interface SslValidation {
  valid: boolean;
  tranId: string;
  amount: bigint | null;
  currency: string;
  bankTranId: string;
}

/**
 * SSLCommerz hosted checkout (v4). Checkout, IPN signature, validation and
 * refund request fields follow SSLCommerz's own PHP and Node SDKs. The refund
 * *response* fields are not in them and are unconfirmed. A callback is never trusted by itself: `validate` asks
 * SSLCommerz about the `val_id` it carries.
 */
@Injectable()
export class SslCommerzGateway extends PaymentGateway {
  private readonly logger = new Logger(SslCommerzGateway.name);

  constructor(private readonly config: ConfigService) {
    super();
  }

  async createSession(input: SessionInput): Promise<GatewaySession> {
    assertTaka(input.currency);
    if (input.amount < MIN_MINOR || input.amount > MAX_MINOR) {
      throw new UnprocessableEntityException(
        'SSLCommerz takes payments from 10 to 500,000 BDT',
      );
    }
    // At most 30 characters, unique per attempt.
    const tranId = `FP${randomBytes(12).toString('hex').toUpperCase()}`;
    const route = (name: string) =>
      callbackUrl(this.config, `payments/sslcommerz/${name}`);
    const { name, email, phone } = input.customer;
    const form = new FormData();
    const fields: Record<string, string> = {
      ...this.credentials(),
      total_amount: toTaka(input.amount),
      currency: 'BDT',
      tran_id: tranId,
      success_url: route('success'),
      fail_url: route('fail'),
      cancel_url: route('cancel'),
      ipn_url: route('ipn'),
      // Required by SSLCommerz; we hold no postal address.
      cus_name: name,
      cus_email: email || 'no-reply@fairpath.invalid',
      cus_phone: phone || '00000000000',
      cus_add1: 'N/A',
      cus_city: 'Dhaka',
      cus_postcode: '1000',
      cus_country: 'Bangladesh',
      shipping_method: 'NO',
      num_of_item: String(input.itemCount),
      product_name: `Booking ${input.bookingRef}`,
      product_category: 'ticket',
      product_profile: 'non-physical-goods',
    };
    for (const [key, value] of Object.entries(fields)) {
      form.set(key, value);
    }
    const body = await requestJson(
      'SSLCommerz',
      `${this.host()}/gwprocess/v4/api.php`,
      { method: 'POST', body: form },
    );
    const url = text(body.GatewayPageURL);
    if (!url) {
      throw new BadGatewayException(
        `SSLCommerz refused the payment: ${text(body.failedreason) || 'no checkout URL'}`,
      );
    }
    return { gatewayTxnId: tranId, redirectUrl: url };
  }

  async validate(valId: string): Promise<SslValidation> {
    const body = await this.get('validationserverAPI.php', { val_id: valId });
    return {
      valid: ['VALID', 'VALIDATED'].includes(text(body.status)),
      tranId: text(body.tran_id),
      amount: toMinor(body.amount),
      currency: text(body.currency_type ?? body.currency),
      bankTranId: text(body.bank_tran_id),
    };
  }

  /** The `verify_sign` of an IPN post (MD5, as SSLCommerz's SDK computes it). */
  validSignature(post: Record<string, unknown>): boolean {
    const sign = text(post.verify_sign);
    const names = text(post.verify_key).split(',').filter(Boolean);
    if (!sign || names.length === 0) {
      return false;
    }
    const data = new Map<string, string>();
    for (const name of names) {
      if (post[name] !== undefined) {
        data.set(name, text(post[name]));
      }
    }
    data.set('store_passwd', md5(this.credentials().store_passwd));
    const joined = [...data.keys()]
      .sort()
      .map((key) => `${key}=${data.get(key)}`)
      .join('&');
    const expected = Buffer.from(md5(joined));
    const given = Buffer.from(sign.toLowerCase());
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async refund(input: RefundInput): Promise<RefundOutcome> {
    if (!input.gatewayRef) {
      throw new GatewayRejectedError('No bank_tran_id on this payment');
    }
    const body = await this.get('merchantTransIDvalidationAPI.php', {
      bank_tran_id: input.gatewayRef,
      refund_amount: toTaka(input.amount),
      refund_remarks: input.reason.slice(0, 255),
      refe_id: `refund-${input.refundId}`,
    });
    // The reference is needed to ask SSLCommerz about this refund later.
    this.logger.log(
      `Refund ${input.refundId}: status "${text(body.status)}", refund_ref_id "${text(body.refund_ref_id)}"`,
    );
    // An acceptance may not mean the money has gone, so it is never reported
    // as processed; only a refusal changes the refund.
    if (text(body.status).toLowerCase() === 'failed') {
      throw new GatewayRejectedError(
        `SSLCommerz refused the refund: ${text(body.errorReason)}`,
      );
    }
    return { status: 'PENDING', reference: text(body.refund_ref_id) || null };
  }

  /** Only a clear "refunded" counts; the response fields are unconfirmed. */
  async refundStatus(input: RefundStatusInput): Promise<RefundState> {
    if (!input.reference) {
      return { state: 'UNKNOWN' };
    }
    const body = await this.get('merchantTransIDvalidationAPI.php', {
      refund_ref_id: input.reference,
    });
    return text(body.status).toLowerCase() === 'refunded'
      ? { state: 'PROCESSED', reference: input.reference }
      : { state: 'UNKNOWN' };
  }

  /**
   * The `val_id`s SSLCommerz lists for a transaction, to be checked with
   * `validate`. The response shape is unconfirmed, so both forms are read.
   */
  async findValIds(tranId: string): Promise<string[]> {
    const body = await this.get('merchantTransIDvalidationAPI.php', {
      tran_id: tranId,
    });
    const rows = Array.isArray(body.element) ? body.element : [body];
    return (rows as Record<string, unknown>[])
      .map((row) => text(row.val_id))
      .filter(Boolean);
  }

  private get(api: string, params: Record<string, string>) {
    const query = new URLSearchParams({
      ...params,
      ...this.credentials(),
      v: '1',
      format: 'json',
    });
    return requestJson(
      'SSLCommerz',
      `${this.host()}/validator/api/${api}?${query.toString()}`,
    );
  }

  private credentials() {
    return {
      store_id: requireSetting(this.config, 'SSLCOMMERZ_STORE_ID'),
      store_passwd: requireSetting(this.config, 'SSLCOMMERZ_STORE_PASSWORD'),
    };
  }

  /** Sandbox unless `SSLCOMMERZ_SANDBOX=false`. */
  private host(): string {
    return this.config.get<string>('SSLCOMMERZ_SANDBOX') === 'false'
      ? 'https://securepay.sslcommerz.com'
      : 'https://sandbox.sslcommerz.com';
  }
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex');
}
