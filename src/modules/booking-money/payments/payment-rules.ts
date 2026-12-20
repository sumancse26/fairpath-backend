/** Pure payment decisions for Cluster F. */

/** Payment statuses money has already been taken (and booked) for. */
const SETTLED = new Set(['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']);
const OPEN = new Set(['INITIATED', 'PENDING']);

/**
 * What a gateway callback does to a payment. A SUCCESS is captured even for a
 * payment that was CANCELLED (the customer finished an older checkout after
 * starting a new one) or FAILED (the gateway changed its mind): the money was
 * taken, so it must be recorded, and `capture` refunds it if the booking can
 * no longer use it. A repeat for a settled payment does nothing.
 */
export function webhookAction(
  paymentStatus: string,
  callback: 'SUCCESS' | 'FAILED',
): 'CAPTURE' | 'FAIL' | 'IGNORE' {
  if (SETTLED.has(paymentStatus)) {
    return 'IGNORE';
  }
  if (callback === 'SUCCESS') {
    return 'CAPTURE';
  }
  return OPEN.has(paymentStatus) ? 'FAIL' : 'IGNORE';
}

/** Whether a trip can still be sold (booked or paid for): OPEN and not yet departed. */
export function tripSellable(
  statusCode: string,
  firstDeparture: Date | null,
  now: Date,
): boolean {
  return (
    statusCode === 'OPEN' &&
    (firstDeparture === null || firstDeparture.getTime() > now.getTime())
  );
}
