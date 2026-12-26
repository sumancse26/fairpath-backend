import { describe, expect, it, vi } from 'vitest';
import { BkashCallbackService } from '../payments/bkash-callback.service.js';
import { PaymentJobs } from './payment-jobs.service.js';

const payment = {
  id: 1n,
  amount: 100n,
  gatewayTxnId: 'T1',
  claimedAt: null as Date | null,
  currency: { code: 'BDT' },
  status: { code: 'CANCELLED' },
  booking: { bookingRef: 'BK1' },
};
const paid = {
  status: 'Completed',
  completed: true,
  trxId: 'TRX1',
  amount: 100n,
  currency: 'BDT',
  invoice: 'BK1',
};
const unpaid = { ...paid, status: 'Initiated', completed: false };

function make(answer: object, over: object = {}) {
  const checkout = {
    find: vi.fn().mockResolvedValue({ ...payment, ...over }),
    settle: vi.fn(),
    fail: vi.fn(),
    mismatch: vi.fn(),
  };
  const bkash = new BkashCallbackService(
    checkout as never,
    { query: vi.fn().mockResolvedValue(answer) } as never,
  );
  const db = {
    payment: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 1n,
          gatewayTxnId: 'T1',
          nextCheckAt: new Date(0),
          checkAttempts: 0,
          gatewayProvider: { code: 'BKASH' },
        },
      ]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn(),
    },
  };
  const jobs = new PaymentJobs(
    db as never,
    checkout as never,
    bkash,
    {} as never,
    {} as never,
  );
  return { jobs, checkout, db };
}

describe('payment recheck job', () => {
  it('recovers a cancelled payment that was in fact paid', async () => {
    const { jobs, checkout, db } = make(paid);
    await jobs.recheckPayments();
    expect(checkout.settle).toHaveBeenCalledWith(1n, 'TRX1');
    expect(db.payment.update).toHaveBeenCalledWith({
      where: { id: 1n },
      data: { nextCheckAt: null },
    });
  });

  it('does not fail a payment that was claimed just now', async () => {
    const { jobs, checkout, db } = make(unpaid, { claimedAt: new Date() });
    await jobs.recheckPayments();
    expect(checkout.fail).not.toHaveBeenCalled();
    expect(db.payment.update).not.toHaveBeenCalled();
  });
});
