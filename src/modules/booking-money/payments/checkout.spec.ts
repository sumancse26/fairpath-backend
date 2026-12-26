import { describe, expect, it, vi } from 'vitest';
import { CheckoutService } from './checkout.service.js';

function make(payment: string, booking: string, confirmed = true) {
  const tx = {
    payment: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        status: { code: payment },
        booking: { status: { code: booking } },
      }),
      update: vi.fn(),
    },
  };
  const db = { $transaction: (run: (t: object) => unknown) => run(tx) };
  const capture = { capture: vi.fn().mockResolvedValue({ confirmed }) };
  const service = new CheckoutService(
    db as never,
    { lock: vi.fn() } as never,
    capture as never,
  );
  return { service, capture, tx };
}

describe('CheckoutService.settle', () => {
  it('records the capture reference and captures', async () => {
    const { service, tx } = make('PENDING', 'HELD');
    await expect(service.settle(1n, 'TRX1')).resolves.toBe('success');
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 1n },
      data: { gatewayRef: 'TRX1', nextCheckAt: null },
    });
  });

  it('does nothing on a repeat', async () => {
    const { service, capture } = make('CAPTURED', 'CONFIRMED');
    await expect(service.settle(1n, 'TRX1')).resolves.toBe('success');
    expect(capture.capture).not.toHaveBeenCalled();
  });

  it('reports a late payment as due for refund', async () => {
    const { service } = make('CANCELLED', 'CANCELLED', false);
    await expect(service.settle(1n, 'TRX1')).resolves.toBe('refund_due');
  });
});
