import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { DatabaseService } from '../../database/database.service.js';
import type { AuthUser } from './types/auth.types.js';
import type { FeatureRecord, NavMenuItem } from './types/nav-menu.types.js';

/** features.status value of a feature shown in the menu. */
export const FEATURE_STATUS_ACTIVE = 1;

/** Ancestor levels fetched at most; guards against a cycle in `parent`. */
const MAX_DEPTH = 10;

const FEATURE_SELECT = {
  id: true,
  parent: true,
  featureKey: true,
  featureName: true,
  moduleName: true,
  routeUrl: true,
  featureIcon: true,
  sortOrder: true,
} satisfies Prisma.FeaturesSelect;

@Injectable()
export class NavMenuService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * The menu tree the user may see. Every check runs in the database query,
   * so only visible features are fetched:
   *  - feature: active (status 1);
   *  - plan:    not switched off for the tenant's plan in plan_feature;
   *  - role:    granted to the user's role in role_features.
   * The parents of granted features are then fetched so the tree can be
   * built; they must pass the feature and plan checks too, and a parent that
   * fails hides its whole branch. Super admins skip the role and plan checks.
   */
  async listForUser(user: AuthUser): Promise<NavMenuItem[]> {
    if (!user.isSuperAdmin && !user.roleId) {
      return [];
    }

    const visible = this.visibleWhere(user);
    const granted = await this.db.features.findMany({
      where: user.isSuperAdmin
        ? visible
        : {
            ...visible,
            roleFeatures: { some: { roleId: BigInt(user.roleId!) } },
          },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: FEATURE_SELECT,
    });

    const rows = [...granted, ...(await this.ancestorsOf(granted, visible))];
    return buildNavTree(rows, new Set(granted.map((f) => f.id.toString())));
  }

  /** Feature and plan checks, shared by granted rows and their parents. */
  private visibleWhere(user: AuthUser): Prisma.FeaturesWhereInput {
    const where: Prisma.FeaturesWhereInput = { status: FEATURE_STATUS_ACTIVE };
    // Only an explicit "off" in the tenant's plan hides a feature; features
    // the plan matrix does not mention are not plan-gated.
    if (!user.isSuperAdmin && user.tenantId) {
      where.NOT = {
        planFeatures: {
          some: {
            isEnabled: false,
            plan: { tenants: { some: { id: BigInt(user.tenantId) } } },
          },
        },
      };
    }
    return where;
  }

  /**
   * Parents (and their parents) of `rows` that are not loaded yet, one query
   * per tree level. Parents that fail `visible` are not returned, so
   * buildNavTree drops the children that hang under them.
   */
  private async ancestorsOf(
    rows: FeatureRecord[],
    visible: Prisma.FeaturesWhereInput,
  ): Promise<FeatureRecord[]> {
    const loaded = new Set(rows.map((r) => r.id));
    const ancestors: FeatureRecord[] = [];
    let level = rows;

    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      const missing = [
        ...new Set(
          level
            .map((r) => r.parent)
            .filter((id): id is bigint => id !== null && !loaded.has(id)),
        ),
      ];
      if (missing.length === 0) break;

      level = await this.db.features.findMany({
        where: { ...visible, id: { in: missing } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: FEATURE_SELECT,
      });
      for (const id of missing) loaded.add(id);
      ancestors.push(...level);
    }
    return ancestors;
  }
}

/**
 * Assembles fetched rows into a tree. A row is shown when it is granted or
 * one of its descendants is, so a parent fetched only as an ancestor appears
 * only above a visible child. A row whose parent was not fetched (inactive,
 * plan-disabled) is dropped with its subtree, and each row is visited once
 * so a cycle cannot loop. Siblings keep the order of `rows`; ancestors are
 * appended after granted rows, so siblings are re-sorted by sort order.
 */
export function buildNavTree(
  rows: FeatureRecord[],
  granted: Set<string>,
): NavMenuItem[] {
  const childrenOf = new Map<string, FeatureRecord[]>();
  for (const row of [...rows].sort(bySortOrder)) {
    const key = row.parent?.toString() ?? 'root';
    const siblings = childrenOf.get(key);
    if (siblings) siblings.push(row);
    else childrenOf.set(key, [row]);
  }

  const visited = new Set<string>();
  const build = (parentKey: string): NavMenuItem[] => {
    const items: NavMenuItem[] = [];
    for (const row of childrenOf.get(parentKey) ?? []) {
      const id = row.id.toString();
      if (visited.has(id)) continue;
      visited.add(id);

      const children = build(id);
      if (!granted.has(id) && children.length === 0) continue;

      items.push({
        id,
        featureKey: row.featureKey,
        featureName: row.featureName,
        moduleName: row.moduleName,
        routeUrl: row.routeUrl,
        featureIcon: row.featureIcon,
        children,
      });
    }
    return items;
  };

  return build('root');
}

function bySortOrder(a: FeatureRecord, b: FeatureRecord): number {
  return a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
