export interface NavMenuItem {
  id: string;
  featureKey: string | null;
  featureName: string;
  moduleName: string | null;
  routeUrl: string | null;
  featureIcon: string | null;
  children: NavMenuItem[];
}

/** A `features` row, as the service selects it. */
export interface FeatureRecord {
  id: bigint;
  parent: bigint | null;
  featureKey: string | null;
  featureName: string;
  moduleName: string | null;
  routeUrl: string | null;
  featureIcon: string | null;
  sortOrder: number;
}
