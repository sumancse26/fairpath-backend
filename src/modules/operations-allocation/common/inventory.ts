/** Pure inventory rules shared by holds, releases, swaps and allocation. */

export const UNIT_STATUS = {
  AVAILABLE: 'AVAILABLE',
  HELD: 'HELD',
  SOLD: 'SOLD',
  BLOCKED: 'BLOCKED',
  CREW: 'CREW',
} as const;

export type UnitStatusCode = (typeof UNIT_STATUS)[keyof typeof UNIT_STATUS];

/** Statuses a hold or booking may change; BLOCKED and CREW are set by hand. */
const DERIVED = new Set<string>([
  UNIT_STATUS.AVAILABLE,
  UNIT_STATUS.HELD,
  UNIT_STATUS.SOLD,
]);

export interface UnitCounts {
  capacity: number;
  heldQty: number;
  soldQty: number;
}

/** Seats still free on a unit. */
export function freeQty(u: UnitCounts): number {
  return Math.max(0, u.capacity - u.heldQty - u.soldQty);
}

/**
 * The status a unit has for its counts: SOLD when fully sold, HELD when
 * nothing is free but some is held, AVAILABLE otherwise. A unit that is
 * BLOCKED or CREW keeps its status.
 */
export function unitStatusFor(
  current: string,
  counts: UnitCounts,
): UnitStatusCode {
  if (!DERIVED.has(current)) {
    return current as UnitStatusCode;
  }
  if (counts.soldQty >= counts.capacity) {
    return UNIT_STATUS.SOLD;
  }
  if (counts.heldQty + counts.soldQty >= counts.capacity) {
    return UNIT_STATUS.HELD;
  }
  return UNIT_STATUS.AVAILABLE;
}

/** Sales channels (SALES_CHANNEL lookup codes) a caller can act through. */
export const CHANNEL = {
  MARKETPLACE: 'MARKETPLACE',
  TENANT_WEB: 'TENANT_WEB',
  COUNTER: 'COUNTER',
  AGENT: 'AGENT',
  API: 'API',
} as const;

/** The inventory pools (ALLOCATION_POOL codes) each channel may sell from. */
export const CHANNEL_POOLS: Record<string, readonly string[]> = {
  MARKETPLACE: ['SHARED', 'MARKETPLACE'],
  TENANT_WEB: ['SHARED', 'TENANT_WEB'],
  COUNTER: ['SHARED', 'COUNTER'],
  AGENT: ['SHARED', 'AGENT'],
  API: ['SHARED', 'API'],
};

/** Pools only the system moves seats into; staff cannot move seats there by hand. */
export const SYSTEM_POOLS: readonly string[] = ['HOLD', 'CREW'];
