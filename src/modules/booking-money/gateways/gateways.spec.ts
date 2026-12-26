import { createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayRejectedError } from '../common/payment-gateway.js';
import {
  deriveKey,
  encryptField,
} from '../../crew-management/common/field-crypto.js';
import { BkashGateway } from './bkash.gateway.js';
import { toMinor, toTaka } from './gateway-util.js';
import { PaymentGateways } from './payment-gateways.js';
import { SslCommerzGateway } from './sslcommerz.gateway.js';

const env: Record<string, string> = {
  SSLCOMMERZ_STORE_ID: 'store',
  SSLCOMMERZ_STORE_PASSWORD: 'secret',
  PUBLIC_API_URL: 'https://api.test',
};
const config = (values: Record<string, string>) =>
  ({ get: (name: string) => values[name] }) as unknown as ConfigService;
const ssl = new SslCommerzGateway(config(env));
const md5 = (v: string) => createHash('md5').update(v).digest('hex');

function answer(body: object) {
  const fetchMock = vi.fn().mockResolvedValue({ json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const refund = {
  gatewayTxnId: 'FP1',
  gatewayRef: 'BANK1',
  amount: 5000,
  reason: 'x',
  refundId: 1,
};

afterEach(() => vi.unstubAllGlobals());

describe('amounts', () => {
  it('converts between poisha and taka exactly', () => {
    expect(toTaka(100_05)).toBe('100.05');
    expect(toMinor('100.5')).toBe(100_50n);
    expect(toMinor('100.0000')).toBe(100_00n);
    expect(toMinor('100.005')).toBeNull();
    expect(toMinor('-1')).toBeNull();
  });
});

describe('SslCommerzGateway', () => {
  const signed = {
    tran_id: 'FP1',
    status: 'VALID',
    verify_key: 'tran_id,status',
    verify_sign: md5(`status=VALID&store_passwd=${md5('secret')}&tran_id=FP1`),
  };

  it('accepts a signed IPN and rejects a forged one', () => {
    expect(ssl.validSignature(signed)).toBe(true);
    expect(ssl.validSignature({ ...signed, status: 'FAILED' })).toBe(false);
    expect(ssl.validSignature({ tran_id: 'FP1' })).toBe(false);
  });

  it('opens a checkout with a form post', async () => {
    const fetchMock = answer({ GatewayPageURL: 'https://pay.test/x' });
    const session = await ssl.createSession({
      bookingRef: 'BK1',
      amount: 150_00,
      currency: 'BDT',
      customer: { name: 'A', email: null, phone: null },
      itemCount: 1,
    });
    expect(session.redirectUrl).toBe('https://pay.test/x');
    const form = fetchMock.mock.calls[0]![1].body as FormData;
    expect(form.get('total_amount')).toBe('150.00');
    expect(form.get('ipn_url')).toBe(
      'https://api.test/api/v1/payments/sslcommerz/ipn',
    );
  });

  it('never reports an accepted refund as processed', async () => {
    answer({ APIConnect: 'DONE', status: 'success' });
    await expect(ssl.refund(refund)).resolves.toMatchObject({
      status: 'PENDING',
    });
    answer({ APIConnect: 'DONE', status: 'processing' });
    await expect(ssl.refund(refund)).resolves.toMatchObject({
      status: 'PENDING',
    });
    answer({ APIConnect: 'DONE', status: 'failed' });
    await expect(ssl.refund(refund)).rejects.toThrow(GatewayRejectedError);
  });

  it('keeps credentials out of a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')));
    await expect(ssl.validate('v')).rejects.toThrow(
      'SSLCommerz did not give a usable response',
    );
  });
});

describe('BkashGateway', () => {
  const settings = {
    BKASH_APP_KEY: 'k',
    BKASH_APP_SECRET: 's',
    BKASH_USERNAME: 'u',
    BKASH_PASSWORD: 'p',
    BKASH_BASE_URL: 'https://bkash.test/v2',
    JWT_SECRET: 'x'.repeat(32),
  };

  function make(payload?: string) {
    const gatewayToken = {
      findUnique: vi.fn().mockResolvedValue(payload ? { payload } : null),
      upsert: vi.fn(),
    };
    const tx = { gatewayToken, $executeRaw: vi.fn() };
    const db = { $transaction: (run: (t: object) => unknown) => run(tx) };
    return {
      gatewayToken,
      bkash: new BkashGateway(config(settings), db as never),
    };
  }

  function reply() {
    return answer({
      id_token: 'TOKEN',
      refresh_token: 'R',
      expires_in: 3600,
      transactionStatus: 'Initiated',
    });
  }

  it('grants once, then reuses the token unprefixed', async () => {
    const fetchMock = reply();
    const { bkash } = make();
    await bkash.query('P1');
    await bkash.query('P1');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://bkash.test/v2/auth/grant-token',
      'https://bkash.test/v2/query/payment',
      'https://bkash.test/v2/query/payment',
    ]);
    expect(fetchMock.mock.calls[1]![1].headers).toMatchObject({
      authorization: 'TOKEN',
      'x-app-key': 'k',
    });
  });

  it('grants again when the stored token cannot be decrypted', async () => {
    const other = deriveKey(undefined, 'y'.repeat(32));
    const fetchMock = reply();
    const { bkash, gatewayToken } = make(encryptField('{}', other));
    await expect(bkash.query('P1')).resolves.toMatchObject({
      status: 'Initiated',
    });
    expect(fetchMock.mock.calls[0]![0]).toContain('grant-token');
    expect(gatewayToken.upsert).toHaveBeenCalled();
  });
});

describe('PaymentGateways', () => {
  const make = (values: Record<string, string>) =>
    new PaymentGateways(
      config(values),
      'bkash' as never,
      'ssl' as never,
      'stub' as never,
    );

  it('uses the stub only outside production', () => {
    expect(make({}).for('BKASH')).toBe('stub');
    expect(make({ BKASH_APP_KEY: 'k' }).for('BKASH')).toBe('bkash');
    expect(() => make({ NODE_ENV: 'production' }).for('NAGAD')).toThrow(
      'not configured',
    );
  });
});
