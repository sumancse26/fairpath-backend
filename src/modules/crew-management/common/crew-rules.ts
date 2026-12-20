import { OPERATING_OFFSET_MINUTES } from '../../operations-allocation/trips/trip-generation.js';

/** Pure rules behind Cluster H (crew, documents, leave and the trip roster). */

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** A span of time, `from` inclusive and `to` exclusive. */
export interface Window {
  from: Date;
  to: Date;
}

/** Duty states that count as "on the roster". */
export const ACTIVE_DUTY = ['ASSIGNED', 'CONFIRMED', 'CHECKED_IN'] as const;
/** Duty states that also use up the person's time (for overlap and rest). */
export const WORKED_DUTY = [...ACTIVE_DUTY, 'COMPLETED'] as const;
/** Trips a roster can no longer change. */
export const CLOSED_TRIP = ['COMPLETED', 'CANCELLED'] as const;

/** Roles that must hold a valid driving licence on the trip's last day. */
export const LICENSE_ROLES = new Set(['DRIVER', 'CO_DRIVER']);

export const DEFAULT_MIN_REST_HOURS = 8;
export const MAX_MIN_REST_HOURS = 48;

/** The instant a calendar date (stored as UTC midnight) starts in UTC+06:00. */
export function dayStart(date: Date): Date {
  return new Date(date.getTime() - OPERATING_OFFSET_MINUTES * MINUTE_MS);
}

/** Inclusive date range as an instant window: start of `start` to the end of `end`. */
export function leaveWindow(start: Date, end: Date): Window {
  return {
    from: dayStart(start),
    to: new Date(dayStart(end).getTime() + DAY_MS),
  };
}

/** Whole days covered by an inclusive date range. */
export function leaveDays(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
}

export function overlaps(a: Window, b: Window): boolean {
  return a.from < b.to && b.from < a.to;
}

/**
 * When a trip runs: its first stop's departure to its last stop's arrival.
 * A trip with no stop times falls back to its whole departure day; with
 * neither it has no window.
 */
export function tripWindow(
  stops: { scheduledArr: Date | null; scheduledDep: Date | null }[],
  departureDate: Date | null,
): Window | null {
  const times = stops
    .flatMap((s) => [s.scheduledDep, s.scheduledArr])
    .filter((t): t is Date => t !== null);
  if (times.length > 0) {
    const ms = times.map((t) => t.getTime());
    const from = Math.min(...ms);
    const to = Math.max(...ms);
    // A one-stop trip still occupies the crew for a moment.
    return {
      from: new Date(from),
      to: new Date(Math.max(to, from + MINUTE_MS)),
    };
  }
  return departureDate ? leaveWindow(departureDate, departureDate) : null;
}

export type RestConflict = 'OVERLAP' | 'REST' | null;

/** How `candidate` clashes with another job of the same person: they overlap, or leave less than the minimum rest between them. */
export function restConflict(
  existing: Window,
  candidate: Window,
  minRestHours: number,
): RestConflict {
  if (overlaps(existing, candidate)) {
    return 'OVERLAP';
  }
  const gap =
    candidate.from >= existing.to
      ? candidate.from.getTime() - existing.to.getTime()
      : existing.from.getTime() - candidate.to.getTime();
  return gap < minRestHours * HOUR_MS ? 'REST' : null;
}

/** Hours of rest wanted between two jobs; keeps a bad setting within 0..48. */
export function clampRestHours(value: number): number {
  return Math.min(Math.max(value, 0), MAX_MIN_REST_HOURS);
}

/**
 * Whether the person holds a driving licence that is still valid when the trip
 * ends (expiry day included). Returns the reason it is not, or null.
 */
export function licenseProblem(
  licences: { expiryDate: Date | null }[],
  tripEnd: Date,
): string | null {
  if (licences.length === 0) {
    return 'has no driving licence on file';
  }
  const latest = licences
    .map((l) => l.expiryDate)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  if (!latest) {
    return 'has no driving licence with an expiry date';
  }
  const validThrough = new Date(dayStart(latest).getTime() + DAY_MS);
  if (validThrough < tripEnd) {
    return `driving licence expires on ${latest.toISOString().slice(0, 10)}, before the trip ends`;
  }
  return null;
}

/** Whether an expiry date is past at `now` (the expiry day itself still counts as valid). */
export function isExpired(expiry: Date, now: Date): boolean {
  return new Date(dayStart(expiry).getTime() + DAY_MS) <= now;
}
