import { describe, expect, it, vi } from 'vitest';
import { BkashCallbackService } from './bkash-callback.service.js';
import { SslCommerzCallbackService } from './sslcommerz-callback.service.js';

const payment = {
  id: 1n,
  bookingId: 2n,
  gatewayTxnId: 'T1',
  claimedAt: null,
  amount: 100_00n,
  returnUrl: 'https://shop.test/done',
  currency: { code: 'BDT' },
  status: { code: 'INITIATED' },
  booking: { bookingRef: 'BK1' },
};

const checkout = () => ({
  find: vi.fn().mockResolvedValue(payment),
  payable: vi.fn().mockResolvedValue(true),
  claim: vi.fn().mockResolvedValue(true),
  settle: vi.fn().mockResolvedValue('success'),
  fail: vi.fn(),
  mismatch: vi.fn(),
});

const completed = {
  status: 'Completed',
  completed: true,
  trxId: 'TRX1',
  amount: 100_00n,
  currency: 'BDT',
  invoice: 'BK1',
};
const initiated = {
  ...completed,
  status: 'Initiated',
  completed: false,
  trxId: '',
};
const errored = { ...initiated, status: '' };

describe('bKash callback', () => {
  function run(status: string, bkash: object, over: object = {}) {
    const c = Object.assign(checkout(), over);
    const service = new BkashCallbackService(c as never, bkash as never);
    return { c, result: service.handle('T1', status) };
  }

  it('executes, settles and redirects with the outcome', async () => {
    const bkash = { execute: vi.fn().mockResolvedValue(completed) };
    const { c, result } = run('success', bkash);
    await expect(result).resolves.toEqual({
      outcome: 'success',
      location: 'https://shop.test/done?payment_status=success&booking_id=2',
    });
    expect(c.settle).toHaveBeenCalledWith(1n, 'TRX1');
  });

  it('never takes money for a booking that cannot be paid', async () => {
    const bkash = {
      execute: vi.fn(),
      query: vi.fn().mockResolvedValue(initiated),
    };
    const { c, result } = run('success', bkash, {
      payable: vi.fn().mockResolvedValue(false),
    });
    expect((await result).outcome).toBe('failed');
    expect(bkash.execute).not.toHaveBeenCalled();
    expect(c.settle).not.toHaveBeenCalled();
  });

  it('asks bKash after an execute timeout', async () => {
    const bkash = {
      execute: vi.fn().mockRejectedValue(new Error('timeout')),
      query: vi.fn().mockResolvedValue(completed),
    };
    const { result } = run('success', bkash);
    expect((await result).outcome).toBe('success');
    expect(bkash.query).toHaveBeenCalledWith('T1');
  });

  it('reports a declined execute as failed', async () => {
    const bkash = {
      execute: vi.fn().mockResolvedValue(errored),
      query: vi.fn().mockResolvedValue(initiated),
    };
    const { c, result } = run('success', bkash);
    expect((await result).outcome).toBe('failed');
    expect(c.fail).toHaveBeenCalledWith(1n);
  });

  it('leaves a payment another request is executing', async () => {
    const bkash = {
      execute: vi.fn(),
      query: vi.fn().mockResolvedValue(initiated),
    };
    const { c, result } = run('success', bkash, {
      claim: vi.fn().mockResolvedValue(false),
    });
    expect((await result).outcome).toBe('pending');
    expect(c.fail).not.toHaveBeenCalled();
  });

  it('does not fail a payment on an error answer', async () => {
    const bkash = { query: vi.fn().mockResolvedValue(errored) };
    const { c, result } = run('cancel', bkash);
    expect((await result).outcome).toBe('pending');
    expect(c.fail).not.toHaveBeenCalled();
  });

  it('ignores a cancel while execute may be running', async () => {
    const bkash = { query: vi.fn().mockResolvedValue(initiated) };
    const { c, result } = run('cancel', bkash, {
      find: vi.fn().mockResolvedValue({ ...payment, claimedAt: new Date() }),
    });
    expect((await result).outcome).toBe('pending');
    expect(c.fail).not.toHaveBeenCalled();
  });

  describe('before another checkout', () => {
    function recheck(answer: object) {
      const c = Object.assign(checkout(), {
        pendingBkash: vi.fn().mockResolvedValue([payment]),
      });
      const bkash = { query: vi.fn().mockResolvedValue(answer) };
      const service = new BkashCallbackService(c as never, bkash as never);
      return { c, result: service.recheckPending(2n) };
    }

    it('settles a paid one and stops', async () => {
      const { c, result } = recheck(completed);
      await expect(result).rejects.toThrow('went through');
      expect(c.settle).toHaveBeenCalledWith(1n, 'TRX1');
    });

    it('fails an unpaid one and carries on', async () => {
      const { c, result } = recheck(initiated);
      await expect(result).resolves.toBeUndefined();
      expect(c.fail).toHaveBeenCalledWith(1n);
    });

    it('stops while bKash gives no clear answer', async () => {
      const { c, result } = recheck(errored);
      await expect(result).rejects.toThrow('still being confirmed');
      expect(c.fail).not.toHaveBeenCalled();
    });
  });

  it('does not settle a different amount', async () => {
    const bkash = {
      execute: vi.fn().mockResolvedValue({ ...completed, amount: 1_00n }),
    };
    const { c, result } = run('success', bkash);
    expect((await result).outcome).toBe('pending');
    expect(c.settle).not.toHaveBeenCalled();
    expect(c.mismatch).toHaveBeenCalled();
  });

  it('believes bKash over a forged cancel', async () => {
    const bkash = {
      execute: vi.fn(),
      query: vi.fn().mockResolvedValue(completed),
    };
    const { c, result } = run('cancel', bkash);
    expect((await result).outcome).toBe('success');
    expect(c.fail).not.toHaveBeenCalled();
  });
});

describe('SSLCommerz callbacks', () => {
  const valid = {
    valid: true,
    tranId: 'T1',
    amount: 100_00n,
    currency: 'BDT',
    bankTranId: 'BANK1',
  };
  const post = { tran_id: 'T1', status: 'VALID', val_id: 'V1' };

  function make(signed: boolean, result: object = valid) {
    const c = checkout();
    const gateway = {
      validSignature: vi.fn().mockReturnValue(signed),
      validate: vi.fn().mockResolvedValue(result),
    };
    return {
      c,
      gateway,
      service: new SslCommerzCallbackService(c as never, gateway as never),
    };
  }

  it('rejects an unsigned IPN before doing anything', async () => {
    const { c, gateway, service } = make(false);
    await expect(service.ipn(post)).rejects.toThrow('Invalid signature');
    expect(c.find).not.toHaveBeenCalled();
    expect(gateway.validate).not.toHaveBeenCalled();
  });

  it('settles a validated IPN', async () => {
    const { c, service } = make(true);
    await service.ipn(post);
    expect(c.settle).toHaveBeenCalledWith(1n, 'BANK1');
  });

  it('does not settle a validation for another transaction', async () => {
    const { c, service } = make(true, { ...valid, tranId: 'OTHER' });
    await service.ipn(post);
    expect(c.settle).not.toHaveBeenCalled();
    expect(c.mismatch).toHaveBeenCalled();
  });

  it('rechecks through validation, and refuses a mismatch', async () => {
    const good = make(true);
    Object.assign(good.gateway, {
      findValIds: vi.fn().mockResolvedValue(['V1']),
    });
    await expect(good.service.recheck(payment as never)).resolves.toBe(true);
    expect(good.gateway.validate).toHaveBeenCalledWith('V1');
    expect(good.c.settle).toHaveBeenCalledWith(1n, 'BANK1');

    const bad = make(true, { ...valid, amount: 1n });
    Object.assign(bad.gateway, {
      findValIds: vi.fn().mockResolvedValue(['V1']),
    });
    await expect(bad.service.recheck(payment as never)).resolves.toBe(false);
    expect(bad.c.settle).not.toHaveBeenCalled();
  });

  it('only redirects on an unsigned cancel', async () => {
    const { c, service } = make(false);
    const { outcome } = await service.browserReturn(post, 'cancel');
    expect(outcome).toBe('failed');
    expect(c.fail).not.toHaveBeenCalled();
    expect(c.settle).not.toHaveBeenCalled();
  });
});
