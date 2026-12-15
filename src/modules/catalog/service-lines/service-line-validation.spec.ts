import { describe, expect, it } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { createServiceLineSchema } from '../dto/catalog.dto.js';
import { orderStops } from './service-line-validation.js';

const stops = (
  list: Array<[seq: number, location: number, offset: number, pd?: boolean]>,
) =>
  createServiceLineSchema.parse({
    service_line: { product_type_id: 1, code: 'RT', name: 'Route' },
    stops: list.map(([seq, location_id, offset_minutes, is_pickup_drop]) => ({
      seq,
      location_id,
      offset_minutes,
      is_pickup_drop,
    })),
  }).stops;

describe('orderStops', () => {
  it('returns stops ordered by seq', () => {
    const ordered = orderStops(
      stops([
        [2, 20, 120],
        [1, 10, 0],
        [3, 30, 300],
      ]),
    );
    expect(ordered.map((s) => s.seq)).toEqual([1, 2, 3]);
  });

  it.each([
    [
      'a gap in seq',
      [
        [1, 10, 0],
        [3, 20, 60],
      ],
    ],
    [
      'a repeated seq',
      [
        [1, 10, 0],
        [1, 20, 60],
      ],
    ],
    [
      'a first offset above 0',
      [
        [1, 10, 5],
        [2, 20, 60],
      ],
    ],
    [
      'a non-increasing offset',
      [
        [1, 10, 0],
        [2, 20, 60],
        [3, 30, 60],
      ],
    ],
    [
      'the same location twice in a row',
      [
        [1, 10, 0],
        [2, 10, 60],
      ],
    ],
    [
      'a last stop closed to drop',
      [
        [1, 10, 0],
        [2, 20, 60, false],
      ],
    ],
  ] as const)('rejects %s', (_name, list) => {
    expect(() => orderStops(stops(list as never))).toThrow(
      UnprocessableEntityException,
    );
  });

  it('allows revisiting a location later in the route', () => {
    expect(() =>
      orderStops(
        stops([
          [1, 10, 0],
          [2, 20, 60],
          [3, 10, 120],
        ]),
      ),
    ).not.toThrow();
  });
});
