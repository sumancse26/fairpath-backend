/** Pure rules behind `GET /dashboard`. */
import {
  formatDateKey,
  OPERATING_OFFSET_MINUTES,
  parseDate,
} from '../trips/trip-generation.js';

const DAY_MS = 86_400_000;

/** Today's business date (`YYYY-MM-DD`) in the operating time zone. */
export function businessDate(now: Date): string {
  return formatDateKey(
    new Date(now.getTime() + OPERATING_OFFSET_MINUTES * 60_000),
  );
}

/** The instants a business date starts (inclusive) and ends (exclusive). */
export function dayRange(date: string): { gte: Date; lt: Date } {
  const start = parseDate(date).getTime() - OPERATING_OFFSET_MINUTES * 60_000;
  return { gte: new Date(start), lt: new Date(start + DAY_MS) };
}

/**
 * Crew a trip needs and still lacks. Each role takes the service line's own
 * minimum when it has one, else the product type's, and is filled only by
 * people of that role: an extra helper never covers a missing driver.
 */
export function crewStatus(
  trip: { productTypeId: bigint; serviceLineId: bigint },
  requirements: {
    productTypeId: bigint;
    serviceLineId: bigint | null;
    crewRoleId: bigint;
    minCount: number;
  }[],
  assignedRoleIds: bigint[],
): { assigned: number; required: number; missing: number } {
  const minimum = new Map<bigint, { own: boolean; count: number }>();
  for (const r of requirements) {
    if (r.productTypeId !== trip.productTypeId) continue;
    const own = r.serviceLineId === trip.serviceLineId;
    if (r.serviceLineId !== null && !own) continue;
    if (own || !minimum.get(r.crewRoleId)?.own) {
      minimum.set(r.crewRoleId, { own, count: r.minCount });
    }
  }

  let required = 0;
  let missing = 0;
  for (const [roleId, { count }] of minimum) {
    const filled = assignedRoleIds.filter((id) => id === roleId).length;
    required += count;
    missing += Math.max(0, count - filled);
  }
  return { assigned: assignedRoleIds.length, required, missing };
}

/**
 * Why a trip's vehicle can't run, or `null`. A renewal adds a document rather
 * than replacing it, so only the latest expiry of each type counts.
 */
export function vehicleWarning(
  trip: {
    status: string;
    supplyMode: string;
    resource: {
      resourceDocuments: {
        expiryDate: Date | null;
        docType: { code: string };
      }[];
    } | null;
  },
  date: Date,
): string | null {
  // Too late to act on a trip that has left.
  if (trip.status === 'DEPARTED' || trip.status === 'COMPLETED') return null;
  if (!trip.resource) {
    // A real-time supplier runs its own vehicles.
    return trip.supplyMode === 'SUPPLIER_REALTIME'
      ? null
      : 'No vehicle assigned';
  }

  const latest = new Map<string, Date>();
  for (const { docType, expiryDate } of trip.resource.resourceDocuments) {
    const known = latest.get(docType.code);
    if (expiryDate && (!known || expiryDate > known)) {
      latest.set(docType.code, expiryDate);
    }
  }
  const expired = [...latest]
    .filter(([, expiry]) => expiry < date)
    .sort((a, b) => a[1].getTime() - b[1].getTime())[0];
  return expired
    ? `${expired[0].replaceAll('_', ' ').toLowerCase()} expired on ${expired[1].toISOString().slice(0, 10)}`
    : null;
}

export interface SalesRow {
  channel: string;
  currency: string;
  amount: number;
  bookings: number;
}

/** Totals per currency; amounts of different currencies are never added. */
export function revenueByCurrency(
  rows: SalesRow[],
): { currency: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount);
  }
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}

/** Keeps the first three and last two characters: `+88*******89`. */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  if (phone.length <= 5) return '*'.repeat(phone.length);
  return `${phone.slice(0, 3)}${'*'.repeat(phone.length - 5)}${phone.slice(-2)}`;
}
