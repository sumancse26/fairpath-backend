/** Pure matching of allocation rules to trips and units. */

export interface TripContext {
  id: bigint;
  tenantId: bigint;
  productTypeId: bigint;
  serviceLineId: bigint;
  resourceId: bigint | null;
  offeringId: bigint | null;
}

export interface RuleScope {
  /** SCOPE_TYPE lookup code of the rule's scope. */
  scopeCode: string;
  scopeId: bigint;
}

/** Whether a rule's scope (tenant, service line, offering, resource, trip...) covers the trip. */
export function ruleCoversTrip(rule: RuleScope, trip: TripContext): boolean {
  switch (rule.scopeCode) {
    case 'PLATFORM':
      return true;
    case 'TENANT':
      return rule.scopeId === trip.tenantId;
    case 'PRODUCT_TYPE':
      return rule.scopeId === trip.productTypeId;
    case 'SERVICE_LINE':
      return rule.scopeId === trip.serviceLineId;
    case 'OFFERING':
      return trip.offeringId !== null && rule.scopeId === trip.offeringId;
    case 'RESOURCE':
      return trip.resourceId !== null && rule.scopeId === trip.resourceId;
    case 'TRIP':
      return rule.scopeId === trip.id;
    default:
      // BRANCH and AGENT rules attach to units by branch/agent, not by trip.
      return false;
  }
}

export interface QuotaUnit {
  id: bigint;
  unitTypeId: bigint;
}

/** The first `quotaCount` units (by id) whose unit type the quota counts; empty `quotaUnitTypeIds` means any. */
export function pickQuotaUnits(
  units: QuotaUnit[],
  quotaUnitTypeIds: bigint[],
  quotaCount: number,
): bigint[] {
  const types = new Set(quotaUnitTypeIds);
  return units
    .filter((u) => types.size === 0 || types.has(u.unitTypeId))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, quotaCount)
    .map((u) => u.id);
}
