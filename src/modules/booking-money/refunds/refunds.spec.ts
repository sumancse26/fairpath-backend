import { describe, expect, it, vi } from 'vitest';
import { GatewayRejectedError } from '../common/payment-gateway.js';
import { RefundSender } from './refund-sender.service.js';
import { refundablePayment } from '../bookings/booking-cancel.service.js';
import { RefundsService } from './refunds.service.js';

const row = {
  id: 3n,
  tenantId: 1n,
  bookingId: 2n,
  paymentId: 4n,
  amount: 100n,
  reason: 'r',
  sentAt: null as Date | null,
  gatewayRefundRef: null,
  status: { code: 'REQUESTED' },
  payment: {
    gatewayTxnId: 'P1',
    gatewayRef: 'TRX1',
    gatewayProvider: { code: 'BKASH' },
  },
};

/** A refund table that honours the `sent_at IS NULL` claim. */
function sender(refund: () => Promise<object>) {
  let sentAt: Date | null = null;
  const update = vi.fn();
  const table = {
    findUniqueOrThrow: vi.fn().mockImplementation(async () => ({ ...row })),
    updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
      if (where.sentAt === null) {
        if (sentAt) {
          return { count: 0 };
        }
        sentAt = data.sentAt;
      }
      return { count: 1 };
    }),
    update,
  };
  const db = {
    refund: table,
    $transaction: (run: (t: object) => unknown) => run({ refund: table }),
  };
  const ops = { idOf: vi.fn().mockResolvedValue(9n), writeOutbox: vi.fn() };
  const send = vi.fn().mockImplementation(refund);
  const service = new RefundSender(
    db as never,
    ops as never,
    { for: () => ({ refund: send }) } as never,
  );
  return { service, send, ops, table };
}

const processed = async () => ({ status: 'PROCESSED', reference: 'R1' });

describe('RefundSender', () => {
  it('sends once however many callers race', async () => {
    const { service, send, ops } = sender(processed);
    await Promise.all([service.send(3n), service.send(3n)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(ops.writeOutbox).toHaveBeenCalledTimes(1);
  });

  it('never resends after a timeout', async () => {
    const { service, send, ops } = sender(async () => {
      throw new Error('timeout');
    });
    await expect(service.send(3n)).resolves.toBe('REQUESTED');
    await service.send(3n);
    expect(send).toHaveBeenCalledTimes(1);
    expect(ops.writeOutbox).not.toHaveBeenCalled();
  });

  it('marks a refused refund FAILED without the event', async () => {
    const { service, ops } = sender(async () => {
      throw new GatewayRejectedError('no');
    });
    await expect(service.send(3n)).resolves.toBe('FAILED');
    expect(ops.writeOutbox).not.toHaveBeenCalled();
  });
});

describe('retrying a refund', () => {
  function make(state: string, gateway = 'BKASH') {
    const found = {
      ...row,
      sentAt: new Date(0),
      approvedBy: null,
      status: { code: 'FAILED' },
      booking: { customerProfileId: null },
      payment: {
        currencyId: 1n,
        paymentMethod: { code: gateway },
        gatewayProvider: { code: gateway },
      },
    };
    const tx = {
      refund: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const db = {
      refund: { findFirst: vi.fn().mockResolvedValue(found) },
      $transaction: (run: (t: object) => unknown) => run(tx),
    };
    const ops = {
      resolveCaller: vi
        .fn()
        .mockResolvedValue({ kind: 'staff', tenantId: 1n, staffId: 7n }),
      idOf: vi.fn().mockResolvedValue(9n),
    };
    const send = {
      check: vi.fn().mockResolvedValue(state),
      send: vi.fn().mockResolvedValue('REQUESTED'),
    };
    const service = new RefundsService(
      db as never,
      ops as never,
      { audit: vi.fn() } as never,
      {} as never,
      send as never,
    );
    return { service, send };
  }

  it('does not resend a refused refund the provider did make', async () => {
    const { service, send } = make('PROCESSED');
    await service.retry(undefined, 3);
    expect(send.send).not.toHaveBeenCalled();
  });

  it('refuses when bKash cannot say', async () => {
    const { service, send } = make('UNKNOWN');
    await expect(service.retry(undefined, 3)).rejects.toThrow('merchant panel');
    expect(send.send).not.toHaveBeenCalled();
  });

  it('resends a refusal SSLCommerz cannot be asked about', async () => {
    const { service, send } = make('UNKNOWN', 'SSLCOMMERZ');
    await service.retry(undefined, 3);
    expect(send.send).toHaveBeenCalledWith(3n);
  });
});

describe('the payment a cancellation refunds', () => {
  it('skips one with its own refund waiting or decided', () => {
    expect(refundablePayment(2n).refunds).toEqual({
      none: {
        status: {
          code: { in: ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'] },
        },
      },
    });
  });
});

describe('approving a late-payment refund', () => {
  function make(method: string) {
    let status = 'PENDING_APPROVAL';
    const tx = {
      refund: {
        updateMany: vi.fn().mockImplementation(async () => {
          const count = status === 'PENDING_APPROVAL' ? 1 : 0;
          status = 'PROCESSED';
          return { count };
        }),
      },
      payment: { update: vi.fn() },
      walletAccount: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const found = {
      ...row,
      approvedBy: null,
      booking: { customerProfileId: 5n },
      payment: { currencyId: 1n, paymentMethod: { code: method } },
    };
    const db = {
      refund: { findFirst: vi.fn().mockResolvedValue(found) },
      $transaction: (run: (t: object) => unknown) => run(tx),
    };
    const ops = {
      resolveCaller: vi
        .fn()
        .mockResolvedValue({ kind: 'staff', tenantId: 1n, staffId: 7n }),
      idOf: vi.fn().mockResolvedValue(9n),
      writeOutbox: vi.fn(),
    };
    const ledger = { post: vi.fn() };
    const send = { send: vi.fn().mockResolvedValue('REQUESTED') };
    const service = new RefundsService(
      db as never,
      ops as never,
      { audit: vi.fn() } as never,
      ledger as never,
      send as never,
    );
    return { service, ledger, send, tx };
  }

  it('leaves revenue alone and pays through the gateway', async () => {
    const { service, ledger, send } = make('BKASH');
    await service.approve(undefined, 3);
    expect(ledger.post.mock.calls[0]![1].lines).toEqual([
      { account: 'LIABILITY_CUSTOMER_WALLET', debit: 100, credit: 0 },
      { account: 'RECEIVABLE_GATEWAY', debit: 0, credit: 100 },
    ]);
    expect(send.send).toHaveBeenCalledWith(3n);
  });

  it('pays only once when approved twice', async () => {
    const { service, ledger, tx } = make('IN_APP_WALLET');
    await service.approve(undefined, 3);
    await expect(service.approve(undefined, 3)).rejects.toThrow(
      'not awaiting approval',
    );
    expect(tx.walletAccount.updateMany).toHaveBeenCalledTimes(1);
    expect(ledger.post).toHaveBeenCalledTimes(1);
  });
});
