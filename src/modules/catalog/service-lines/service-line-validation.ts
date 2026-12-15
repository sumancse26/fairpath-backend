import { UnprocessableEntityException } from '@nestjs/common';
import type { CreateServiceLineDto } from '../dto/catalog.dto.js';

type Stop = CreateServiceLineDto['stops'][number];

function fail(message: string): never {
  throw new UnprocessableEntityException(`Invalid stops: ${message}`);
}

/**
 * Stops must form a usable route: sequence 1..n without gaps, the first stop
 * at offset 0, offsets strictly increasing, no stop repeated back to back,
 * and the first and last stop open to boarding / alighting.
 * Returns the stops ordered by `seq`.
 */
export function orderStops(stops: Stop[]): Stop[] {
  const ordered = [...stops].sort((a, b) => a.seq - b.seq);
  ordered.forEach((stop, i) => {
    if (stop.seq !== i + 1) {
      fail('seq must run 1, 2, 3 ... without gaps or repeats');
    }
    if (i === 0 && stop.offset_minutes !== 0) {
      fail('the first stop must have offset_minutes 0');
    }
    const prev = ordered[i - 1];
    if (prev) {
      if (stop.offset_minutes <= prev.offset_minutes) {
        fail(`offset_minutes must increase (stop ${stop.seq})`);
      }
      if (stop.location_id === prev.location_id) {
        fail(`stops ${prev.seq} and ${stop.seq} use the same location`);
      }
    }
  });
  if (
    !ordered[0]!.is_pickup_drop ||
    !ordered[ordered.length - 1]!.is_pickup_drop
  ) {
    fail('the first and last stop must allow pickup and drop');
  }
  return ordered;
}
