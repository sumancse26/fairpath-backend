import { describe, expect, it } from 'vitest';
import {
  bookingRef,
  cancelsEveryItem,
  matchSeats,
  promoDiscount,
} from './booking-pricing.js';

describe('bookingRef', () => {
  it('formats BK-YYYYMM-XXXXX', () => {
    expect(bookingRef(new Date('2026-11-09T10:00:00Z'), () => 0)).toBe(
      'BK-202611-AAAAA',
    );
  });

  it('never uses look-alike characters', () => {
    for (let i = 0; i < 200; i++) {
      expect(bookingRef(new Date('2026-01-01T00:00:00Z'))).toMatch(
        /^BK-202601-[A-HJ-NP-Z2-9]{5}$/,
      );
    }
  });
});

describe('promoDiscount', () => {
  it('rounds a percentage down', () => {
    expect(promoDiscount('PERCENT', 10, 1999, 0)).toBe(199);
  });

  it('applies a flat amount', () => {
    expect(promoDiscount('FLAT', 5000, 20000, 0)).toBe(5000);
  });

  it('respects the cap, treating 0 as no cap', () => {
    expect(promoDiscount('PERCENT', 50, 100000, 10000)).toBe(10000);
    expect(promoDiscount('PERCENT', 50, 100000, 0)).toBe(50000);
  });

  it('never exceeds the cart or goes negative', () => {
    expect(promoDiscount('FLAT', 99999, 1000, 0)).toBe(1000);
    expect(promoDiscount('FLAT', -5, 1000, 0)).toBe(0);
  });
});

describe('matchSeats', () => {
  it('accepts exactly one traveler per held seat', () => {
    expect(matchSeats(['A1', 'A2'], ['A2', 'A1'])).toEqual({
      missing: [],
      unknown: [],
      duplicate: [],
    });
  });

  it('reports missing, unknown and duplicate seats', () => {
    expect(matchSeats(['A1', 'A2'], ['A1', 'A1', 'B9'])).toEqual({
      missing: ['A2'],
      unknown: ['B9'],
      duplicate: ['A1'],
    });
  });
});

describe('seat labels', () => {
  it('match whatever the case or surrounding spaces', () => {
    expect(matchSeats(['A1', 'B2'], ['a1', ' b2 '])).toEqual({
      missing: [],
      unknown: [],
      duplicate: [],
    });
    expect(matchSeats(['A1'], ['A1', 'a1']).duplicate).toEqual(['A1']);
  });
});

describe('cancelsEveryItem', () => {
  it('is true only when every active item is chosen', () => {
    expect(cancelsEveryItem([1n, 2n], [2n, 1n])).toBe(true);
    expect(cancelsEveryItem([1n, 2n], [1n])).toBe(false);
    expect(cancelsEveryItem([], [])).toBe(true);
  });
});
