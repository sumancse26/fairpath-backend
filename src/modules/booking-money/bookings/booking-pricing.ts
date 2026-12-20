import { randomInt } from 'node:crypto';

/** Characters of a booking reference suffix; no 0/O/1/I so it reads cleanly over the phone. */
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A human-readable reference such as BK-202611-XY98A. */
export function bookingRef(
  now: Date,
  pick: (max: number) => number = (max) => randomInt(max),
): string {
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  let suffix = '';
  for (let i = 0; i < 5; i++) {
    suffix += REF_ALPHABET[pick(REF_ALPHABET.length)];
  }
  return `BK-${ym}-${suffix}`;
}

/**
 * Discount a promo gives on a cart, in minor units, never above the cart.
 * PERCENT: `value` is a percentage (10 = 10%), rounded down. FLAT: `value`
 * is an amount. `cap` is the promo's max discount; 0 means no cap.
 */
export function promoDiscount(
  type: 'PERCENT' | 'FLAT',
  value: number,
  cart: number,
  cap: number,
): number {
  const raw = type === 'PERCENT' ? Math.floor((cart * value) / 100) : value;
  const capped = cap > 0 ? Math.min(raw, cap) : raw;
  return Math.max(0, Math.min(capped, cart));
}

export interface SeatMatch {
  /** Seat labels held but without a traveler. */
  missing: string[];
  /** Traveler seat labels not among the held seats. */
  unknown: string[];
  /** Seat labels given to more than one traveler. */
  duplicate: string[];
}

/** The form seat labels are compared in: trimmed, case ignored (a1 is A1). */
export function seatKey(label: string): string {
  return label.trim().toUpperCase();
}

/** Checks travelers cover the held seats exactly, one traveler per seat. Case is ignored. */
export function matchSeats(
  heldLabels: string[],
  travelerLabels: string[],
): SeatMatch {
  const held = new Set(heldLabels.map(seatKey));
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const label of travelerLabels.map(seatKey)) {
    if (seen.has(label)) {
      duplicate.add(label);
    }
    seen.add(label);
  }
  return {
    missing: heldLabels.filter((l) => !seen.has(seatKey(l))),
    unknown: [...seen].filter((l) => !held.has(l)),
    duplicate: [...duplicate],
  };
}

/**
 * An unpaid booking is cancelled whole: its price, payment amount and promo
 * were fixed for every seat, so dropping some would leave a payment that no
 * longer matches the booking. True when `chosen` is every active item.
 */
export function cancelsEveryItem(
  activeIds: bigint[],
  chosen: bigint[],
): boolean {
  const picked = new Set(chosen);
  return activeIds.every((id) => picked.has(id));
}
