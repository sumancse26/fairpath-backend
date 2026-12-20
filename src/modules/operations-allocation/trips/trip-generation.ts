import { UnprocessableEntityException } from '@nestjs/common';

/** Pure helpers behind `POST /trips/generate`. */

/** Operating time zone, UTC+06:00 (Asia/Dhaka), fixed so there is no DST. */
export const OPERATING_OFFSET_MINUTES = 6 * 60;

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` to the UTC midnight it names. */
export function parseDate(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

export function formatDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** ISO weekday of a UTC date: 1 = Monday ... 7 = Sunday. */
export function isoWeekday(d: Date): number {
  return d.getUTCDay() || 7;
}

/**
 * The dates in [from, to] a schedule runs: right weekday and inside its
 * valid_from / valid_to window (either may be open).
 */
export function scheduleDates(
  schedule: {
    daysOfWeek: number[];
    validFrom: Date | null;
    validTo: Date | null;
  },
  from: Date,
  to: Date,
): Date[] {
  const days = new Set(schedule.daysOfWeek);
  const dates: Date[] = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
    const d = new Date(t);
    if (!days.has(isoWeekday(d))) {
      continue;
    }
    if (schedule.validFrom && d < schedule.validFrom) {
      continue;
    }
    if (schedule.validTo && d > schedule.validTo) {
      continue;
    }
    dates.push(d);
  }
  return dates;
}

/** The instant a trip leaves its first stop: the date at the `Time` column's clock, in UTC+06:00. */
export function departureInstant(date: Date, timeOfDay: Date | null): Date {
  const t = timeOfDay ?? new Date(0);
  const ms =
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      t.getUTCHours(),
      t.getUTCMinutes(),
      t.getUTCSeconds(),
    ) -
    OPERATING_OFFSET_MINUTES * 60_000;
  return new Date(ms);
}

export function addMinutes(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * 60_000);
}

export function buildTripCode(scheduleId: bigint, date: Date): string {
  return `TRIP-${formatDateKey(date).replaceAll('-', '')}-${scheduleId}`;
}

export interface StopDraft {
  seq: number;
  locationId: bigint;
  scheduledArr: Date | null;
  scheduledDep: Date | null;
}

/** Trip stops with real times: the first has no arrival, the last no departure. */
export function buildStops(
  serviceStops: { seq: number; locationId: bigint; offsetMinutes: number }[],
  departure: Date,
): StopDraft[] {
  const ordered = [...serviceStops].sort((a, b) => a.seq - b.seq);
  return ordered.map((s, i) => {
    const at = addMinutes(departure, s.offsetMinutes);
    return {
      seq: s.seq,
      locationId: s.locationId,
      scheduledArr: i === 0 ? null : at,
      scheduledDep: i === ordered.length - 1 ? null : at,
    };
  });
}

export interface LayoutCellInput {
  id: bigint;
  parentCellId: bigint | null;
  rowIndex: number;
  colIndex: number;
  label: string;
  cellTypeId: bigint;
  unitTypeId: bigint;
  positionId: bigint;
  capacity: number;
}

export interface LayoutPartInput {
  partNo: number;
  name: string;
  layoutId: bigint;
  layoutVersion: number;
  cells: LayoutCellInput[];
}

export interface UnitDraft {
  label: string;
  cellId: bigint;
  parentCellId: bigint | null;
  cellTypeId: bigint;
  unitTypeId: bigint;
  capacity: number;
  attributes: Record<string, number>;
}

/**
 * One draft unit per sellable cell. With several resource parts the label is
 * prefixed with the part number so labels stay unique across the trip.
 */
export function buildUnitDrafts(
  parts: LayoutPartInput[],
  sellableCellTypeIds: Set<bigint>,
): UnitDraft[] {
  const prefix = parts.length > 1;
  const drafts: UnitDraft[] = [];
  const seen = new Set<string>();
  for (const part of [...parts].sort((a, b) => a.partNo - b.partNo)) {
    for (const cell of part.cells) {
      if (!sellableCellTypeIds.has(cell.cellTypeId)) {
        continue;
      }
      const label = (
        prefix ? `P${part.partNo}-${cell.label}` : cell.label
      ).slice(0, 30);
      const key = label.toLowerCase();
      if (seen.has(key)) {
        throw new UnprocessableEntityException(
          `Layout has two cells labelled ${label}`,
        );
      }
      seen.add(key);
      drafts.push({
        label,
        cellId: cell.id,
        parentCellId: cell.parentCellId,
        cellTypeId: cell.cellTypeId,
        unitTypeId: cell.unitTypeId,
        capacity: cell.capacity,
        attributes: {
          part_no: part.partNo,
          row_index: cell.rowIndex,
          col_index: cell.colIndex,
          position_id: Number(cell.positionId),
        },
      });
    }
  }
  if (drafts.length === 0) {
    throw new UnprocessableEntityException(
      'The resource layout has no sellable cells',
    );
  }
  return drafts;
}

export interface FareRuleCandidate {
  id: bigint;
  serviceLineId: bigint | null;
  amount: bigint;
  currencyId: bigint;
  priority: number;
  version: number;
  validFrom: Date | null;
  validTo: Date | null;
}

/**
 * The BASE fare for a departure: among active rules valid at that time, one
 * for the service line beats an offering-wide one, then the highest priority
 * and newest version win. Rules with no amount are ignored.
 */
export function pickBaseFare(
  rules: FareRuleCandidate[],
  serviceLineId: bigint,
  departure: Date,
): FareRuleCandidate | null {
  const live = rules.filter(
    (r) =>
      r.amount > 0n &&
      (r.serviceLineId === null || r.serviceLineId === serviceLineId) &&
      (!r.validFrom || r.validFrom <= departure) &&
      (!r.validTo || r.validTo > departure),
  );
  live.sort((a, b) => {
    const scopeA = a.serviceLineId === null ? 0 : 1;
    const scopeB = b.serviceLineId === null ? 0 : 1;
    return scopeB - scopeA || b.priority - a.priority || b.version - a.version;
  });
  return live[0] ?? null;
}

export interface TimedStop {
  seq: number;
  scheduledArr: Date | null;
  scheduledDep: Date | null;
}

/**
 * Shifts stops from `fromSeq` onward by `minutes` and checks every time on the
 * trip still runs forward (no stop departs before it arrives, nor arrives
 * before the previous stop departed). Returns only the shifted stops; a 422 if
 * there is none or the order would break.
 */
export function shiftStops<T extends TimedStop>(
  stops: T[],
  fromSeq: number,
  minutes: number,
): T[] {
  const ordered = [...stops].sort((a, b) => a.seq - b.seq);
  const shifted = ordered.map((s) =>
    s.seq < fromSeq
      ? s
      : {
          ...s,
          scheduledArr: s.scheduledArr
            ? addMinutes(s.scheduledArr, minutes)
            : null,
          scheduledDep: s.scheduledDep
            ? addMinutes(s.scheduledDep, minutes)
            : null,
        },
  );
  if (!shifted.some((s) => s.seq >= fromSeq)) {
    throw new UnprocessableEntityException(
      `Trip has no stop from sequence ${fromSeq}`,
    );
  }
  let last = -Infinity;
  for (const s of shifted) {
    for (const t of [s.scheduledArr, s.scheduledDep]) {
      if (!t) {
        continue;
      }
      if (t.getTime() < last) {
        throw new UnprocessableEntityException(
          `A delay of ${minutes} minutes from stop ${fromSeq} would put stop ${s.seq} before the stop ahead of it`,
        );
      }
      last = t.getTime();
    }
  }
  return shifted.filter((s) => s.seq >= fromSeq);
}
