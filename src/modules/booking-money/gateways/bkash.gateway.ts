import { BadGatewayException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../../database/database.service.js';
import {
  decryptField,
  deriveKey,
  encryptField,
} from '../../crew-management/common/field-crypto.js';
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

/** Refresh this long before the id_token runs out. */
const TOKEN_MARGIN_MS = 5 * 60_000;
/** bKash allows execute and refund 30 seconds; give up only after that. */
const MONEY_TIMEOUT_MS = 35_000;

interface Token {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** What execute and query tell us about a payment. */
export interface BkashPayment {
  /** bKash's `transactionStatus`; empty when it answered with an error. */
  status: string;
  completed: boolean;
  trxId: string;
  amount: bigint | null;
  currency: string;
  invoice: string;
}

/**
 * bKash tokenized (URL) checkout, v2 API (developer.bka.sh). Money moves only
 * when `execute` is called, after the customer approves on bKash's page.
 */
@Injectable()
export class BkashGateway extends PaymentGateway {
  private cached: Token | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly db: DatabaseService,
  ) {
    super();
  }

  async createSession(input: SessionInput): Promise<GatewaySession> {
    assertTaka(input.currency);
    const body = await this.call('payment/create', {
      payerReference: input.bookingRef,
      callbackURL: callbackUrl(this.config, 'payments/bkash/callback'),
      amount: toTaka(input.amount),
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: input.bookingRef,
    });
    const paymentId = text(body.paymentId ?? body.paymentID);
    const url = text(body.bkashURL ?? body.bKashURL);
    if (!paymentId || !url) {
      throw new BadGatewayException('bKash refused to create the payment');
    }
    return { gatewayTxnId: paymentId, redirectUrl: url };
  }

  async execute(paymentId: string): Promise<BkashPayment> {
    return toPayment(
      await this.call('payment/execute', { paymentId }, MONEY_TIMEOUT_MS),
    );
  }

  async query(paymentId: string): Promise<BkashPayment> {
    return toPayment(await this.call('query/payment', { paymentId }));
  }

  async refund(input: RefundInput): Promise<RefundOutcome> {
    if (!input.gatewayRef) {
      throw new GatewayRejectedError('No bKash trxID on this payment');
    }
    const body = await this.call(
      'refund/payment/transaction',
      {
        paymentId: input.gatewayTxnId,
        trxId: input.gatewayRef,
        refundAmount: toTaka(input.amount),
        sku: `refund-${input.refundId}`,
        reason: input.reason.slice(0, 255),
      },
      MONEY_TIMEOUT_MS,
    );
    const reference = text(body.refundTrxId) || null;
    if (text(body.refundTransactionStatus) === 'Completed') {
      return { status: 'PROCESSED', reference };
    }
    const code = text(body.externalCode ?? body.internalCode);
    if (code) {
      throw new GatewayRejectedError(`bKash refused the refund (${code})`);
    }
    return { status: 'PENDING', reference };
  }

  async refundStatus(input: RefundStatusInput): Promise<RefundState> {
    const body = await this.call('refund/payment/status', {
      paymentId: input.gatewayTxnId,
      trxId: input.gatewayRef ?? '',
    });
    // An error answer is not proof that nothing was refunded.
    if (!Array.isArray(body.refundTransactions)) {
      return { state: 'UNKNOWN' };
    }
    const rows = body.refundTransactions as Record<string, unknown>[];
    // A row we cannot read might be this refund.
    if (rows.some((t) => toMinor(t.refundAmount) === null)) {
      return { state: 'UNKNOWN' };
    }
    const same = rows.filter(
      (t) =>
        toMinor(t.refundAmount) === BigInt(input.amount) &&
        !input.knownReferences.includes(text(t.refundTrxId)),
    );
    const done = same.find(
      (t) => text(t.refundTransactionStatus) === 'Completed',
    );
    if (done) {
      return { state: 'PROCESSED', reference: text(done.refundTrxId) || null };
    }
    return { state: same.length === 0 ? 'ABSENT' : 'UNKNOWN' };
  }

  private async call(
    path: string,
    body: Record<string, string>,
    timeoutMs?: number,
  ) {
    const token = await this.token();
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        // bKash's samples send the id_token as it is, without "Bearer".
        authorization: token,
        'x-app-key': requireSetting(this.config, 'BKASH_APP_KEY'),
      },
      body: JSON.stringify(body),
    };
    return requestJson('bKash', this.url(path), init, timeoutMs);
  }

  private url(path: string): string {
    // No default: sandbox and live hosts differ and must be chosen explicitly.
    const base = requireSetting(this.config, 'BKASH_BASE_URL');
    return `${base.replace(/\/+$/, '')}/${path}`;
  }

  /**
   * bKash allows only two token calls an hour, so the token is shared through
   * the database (encrypted) and renewed under a lock.
   */
  private async token(): Promise<string> {
    if (this.fresh(this.cached)) {
      return this.cached.idToken;
    }
    const key = deriveKey(
      this.config.get<string>('DATA_ENCRYPTION_KEY'),
      requireSetting(this.config, 'JWT_SECRET'),
    );
    this.cached = await this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('gateway-token:BKASH', 0))`;
        const row = await tx.gatewayToken.findUnique({
          where: { gateway: 'BKASH' },
        });
        const stored = row ? readToken(row.payload, key) : null;
        if (this.fresh(stored)) {
          return stored;
        }
        const token =
          (stored && (await this.issue('refresh-token', stored))) ??
          (await this.issue('grant-token'));
        if (!token) {
          throw new BadGatewayException('bKash did not issue a token');
        }
        const payload = encryptField(JSON.stringify(token), key);
        await tx.gatewayToken.upsert({
          where: { gateway: 'BKASH' },
          create: { gateway: 'BKASH', payload },
          update: { payload },
        });
        return token;
      },
      // Room for a refresh followed by a grant.
      { timeout: 45_000 },
    );
    return this.cached.idToken;
  }

  private fresh(token: Token | null): token is Token {
    return token !== null && token.expiresAt - TOKEN_MARGIN_MS > Date.now();
  }

  private async issue(
    kind: 'grant-token' | 'refresh-token',
    previous?: Token,
  ): Promise<Token | null> {
    const body = await requestJson('bKash', this.url(`auth/${kind}`), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        username: requireSetting(this.config, 'BKASH_USERNAME'),
        password: requireSetting(this.config, 'BKASH_PASSWORD'),
      },
      body: JSON.stringify({
        app_key: requireSetting(this.config, 'BKASH_APP_KEY'),
        app_secret: requireSetting(this.config, 'BKASH_APP_SECRET'),
        ...(previous && { refresh_token: previous.refreshToken }),
      }),
    });
    const idToken = text(body.id_token);
    if (!idToken) {
      return null;
    }
    return {
      idToken,
      refreshToken: text(body.refresh_token) || (previous?.refreshToken ?? ''),
      expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    };
  }
}

/** Null when it cannot be read, e.g. after the encryption key changed. */
function readToken(payload: string, key: Buffer): Token | null {
  try {
    return JSON.parse(decryptField(payload, key)) as Token;
  } catch {
    return null;
  }
}

function toPayment(body: Record<string, unknown>): BkashPayment {
  return {
    status: text(body.transactionStatus),
    completed: text(body.transactionStatus) === 'Completed',
    trxId: text(body.trxId ?? body.trxID),
    amount: toMinor(body.amount),
    currency: text(body.currency),
    invoice: text(body.merchantInvoiceNumber ?? body.merchantInvoice),
  };
}
