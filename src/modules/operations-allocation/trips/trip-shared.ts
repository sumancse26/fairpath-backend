import { Prisma } from '../../../generated/prisma/client.js';
import type { TripContext } from '../allocation/rule-scope.js';
import type { OperationsAccessService } from '../common/operations-access.service.js';

export const TRIP_SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  serviceLineId: true,
  resourceId: true,
  tripCode: true,
  departureDate: true,
  statusId: true,
  supplyModeId: true,
  offeringSnapshot: true,
  policyVersion: true,
  createdAt: true,
  version: true,
} satisfies Prisma.TripSelect;

export const TRIP_WITH_LAYOUT = {
  ...TRIP_SELECT,
  layoutSnapshot: true,
} satisfies Prisma.TripSelect;

export const UNIT_SELECT = {
  id: true,
  tenantId: true,
  tripId: true,
  branchId: true,
  agentId: true,
  parentUnitId: true,
  unitLabel: true,
  cellTypeId: true,
  unitTypeId: true,
  statusId: true,
  poolId: true,
  eligibilityLockId: true,
  basePrice: true,
  currentPrice: true,
  currencyId: true,
  capacity: true,
  heldQty: true,
  soldQty: true,
  attributes: true,
  version: true,
} satisfies Prisma.TripUnitSelect;

export type TripRow = Prisma.TripGetPayload<{ select: typeof TRIP_SELECT }> & {
  layoutSnapshot?: Prisma.JsonValue | null;
};
export type UnitRow = Prisma.TripUnitGetPayload<{ select: typeof UNIT_SELECT }>;

export type Caller = Awaited<
  ReturnType<OperationsAccessService['resolveCaller']>
>;

export function stopSpan(
  stops: { scheduledArr: Date | null; scheduledDep: Date | null }[],
): { start: number; end: number } | null {
  const times = stops.flatMap((s) =>
    [s.scheduledArr, s.scheduledDep].flatMap((d) => (d ? [d.getTime()] : [])),
  );
  return times.length === 0
    ? null
    : { start: Math.min(...times), end: Math.max(...times) };
}

export function tripContext(t: {
  id: bigint;
  tenantId: bigint;
  productTypeId: bigint;
  serviceLineId: bigint;
  resourceId: bigint | null;
  offeringSnapshot: Prisma.JsonValue | null;
}): TripContext {
  const snap = t.offeringSnapshot as { offering_id?: unknown } | null;
  const offering = Number(snap?.offering_id);
  return {
    id: t.id,
    tenantId: t.tenantId,
    productTypeId: t.productTypeId,
    serviceLineId: t.serviceLineId,
    resourceId: t.resourceId,
    offeringId: Number.isSafeInteger(offering) ? BigInt(offering) : null,
  };
}

export function toTrip(r: TripRow) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    service_line_id: Number(r.serviceLineId),
    resource_id: r.resourceId === null ? null : Number(r.resourceId),
    trip_code: r.tripCode,
    departure_date: r.departureDate
      ? r.departureDate.toISOString().slice(0, 10)
      : null,
    status_id: Number(r.statusId),
    supply_mode_id: Number(r.supplyModeId),
    layout_snapshot: r.layoutSnapshot ?? null,
    offering_snapshot: r.offeringSnapshot ?? null,
    policy_version: r.policyVersion,
    created_at: r.createdAt.toISOString(),
    version: r.version,
  };
}

export function toStop(s: {
  tripId: bigint;
  seq: number;
  locationId: bigint;
  scheduledArr: Date | null;
  scheduledDep: Date | null;
}) {
  return {
    trip_id: Number(s.tripId),
    seq: s.seq,
    location_id: Number(s.locationId),
    scheduled_arr: s.scheduledArr ? s.scheduledArr.toISOString() : null,
    scheduled_dep: s.scheduledDep ? s.scheduledDep.toISOString() : null,
  };
}

export function toUnit(u: UnitRow) {
  return {
    id: Number(u.id),
    tenant_id: Number(u.tenantId),
    trip_id: Number(u.tripId),
    branch_id: u.branchId === null ? null : Number(u.branchId),
    agent_id: u.agentId === null ? null : Number(u.agentId),
    parent_unit_id: u.parentUnitId === null ? null : Number(u.parentUnitId),
    unit_label: u.unitLabel,
    cell_type_id: Number(u.cellTypeId),
    unit_type_id: Number(u.unitTypeId),
    status_id: Number(u.statusId),
    pool_id: Number(u.poolId),
    eligibility_lock_id:
      u.eligibilityLockId === null ? null : Number(u.eligibilityLockId),
    base_price: Number(u.basePrice),
    current_price: Number(u.currentPrice),
    currency_id: Number(u.currencyId),
    capacity: u.capacity,
    held_qty: u.heldQty,
    sold_qty: u.soldQty,
    attributes: u.attributes ?? {},
    version: u.version,
  };
}

export const MAX_SEARCH_CANDIDATES = 500;

/** Trips on sale on a date that call at both places; `rideBetween` checks the order. */
export function onSaleWhere(
  openStatusId: bigint,
  date: Date,
  originIds: bigint[],
  destinationIds: bigint[],
) {
  return {
    statusId: openStatusId,
    departureDate: date,
    AND: [
      { tripStops: { some: { locationId: { in: originIds } } } },
      { tripStops: { some: { locationId: { in: destinationIds } } } },
    ],
  } satisfies Prisma.TripWhereInput;
}

/**
 * Where a passenger boards and leaves this trip, or null when it runs the other
 * way or has already left the origin: nothing there can be sold.
 */
export function rideBetween<
  S extends { seq: number; locationId: bigint; scheduledDep: Date | null },
>(stops: S[], originIds: bigint[], destinationIds: bigint[]) {
  const ordered = [...stops].sort((a, b) => a.seq - b.seq);
  const from = ordered.find((s) => originIds.includes(s.locationId));
  const to = ordered.find(
    (s) => destinationIds.includes(s.locationId) && from && s.seq > from.seq,
  );
  const gone =
    !!from?.scheduledDep && from.scheduledDep.getTime() <= Date.now();
  return from && to && !gone ? { from, to } : null;
}

export function freeQty(u: {
  capacity: number;
  heldQty: number;
  soldQty: number;
}): number {
  return u.capacity - u.heldQty - u.soldQty;
}
