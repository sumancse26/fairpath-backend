import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FEATURE_STATUS_ACTIVE,
  NavMenuService,
  buildNavTree,
} from './nav-menu.service.js';
import type { AuthUser } from './types/auth.types.js';
import type { FeatureRecord } from './types/nav-menu.types.js';

const row = (
  id: number,
  parent: number | null = null,
  sortOrder = id * 10,
): FeatureRecord => ({
  id: BigInt(id),
  parent: parent === null ? null : BigInt(parent),
  featureKey: null,
  featureName: `F${id}`,
  moduleName: null,
  routeUrl: `/f${id}`,
  featureIcon: null,
  sortOrder,
});

const names = (items: { featureName: string; children: any[] }[]): unknown =>
  items.map((i) =>
    i.children.length ? { [i.featureName]: names(i.children) } : i.featureName,
  );

const ids = (...n: number[]) => new Set(n.map(String));

describe('buildNavTree', () => {
  it('nests children under their parent', () => {
    const tree = buildNavTree(
      [row(1), row(2, 1), row(3, 1), row(4), row(5, 3)],
      ids(1, 2, 3, 4, 5),
    );
    expect(names(tree)).toEqual([{ F1: ['F2', { F3: ['F5'] }] }, 'F4']);
    expect(tree[0]).toMatchObject({ id: '1', routeUrl: '/f1' });
  });

  it('orders siblings by sortOrder, whatever the row order', () => {
    const tree = buildNavTree(
      [row(2, null, 20), row(3, null, 30), row(1, null, 10)],
      ids(1, 2, 3),
    );
    expect(names(tree)).toEqual(['F1', 'F2', 'F3']);
  });

  it('shows an ancestor only above a granted child', () => {
    const tree = buildNavTree([row(4, 2), row(1), row(2, 1), row(5)], ids(4));
    expect(names(tree)).toEqual([{ F1: [{ F2: ['F4'] }] }]);
  });

  it('drops rows whose parent was not fetched', () => {
    expect(names(buildNavTree([row(2, 1), row(3)], ids(2, 3)))).toEqual(['F3']);
  });
});

describe('NavMenuService', () => {
  let service: NavMenuService;
  let db: any;
  const user: AuthUser = {
    id: '10',
    email: 'staff@tenant.com',
    fullName: 'Staff',
    phone: null,
    status: '15',
    isSuperAdmin: false,
    roleId: '3',
    roleName: 'Agent',
    tenantId: '1',
    tenantName: 'Tenant',
    branchId: null,
  };
  const planOff = {
    NOT: {
      planFeatures: {
        some: {
          isEnabled: false,
          plan: { tenants: { some: { id: 1n } } },
        },
      },
    },
  };

  const direct = { userFeatures: { some: { staffUserId: 10n } } };
  const shared = { roleFeatures: { some: { roleId: 3n } } };
  const override = { tenantId: 1n, roleId: 3n };
  const grants = {
    OR: [
      {
        ...shared,
        tenantRoleFeatures: { none: { ...override, isGranted: false } },
      },
      { tenantRoleFeatures: { some: { ...override, isGranted: true } } },
      direct,
    ],
  };

  beforeEach(() => {
    db = { features: { findMany: vi.fn() } };
    service = new NavMenuService(db);
  });

  it('filters by feature, plan and role in the query, then loads parents', async () => {
    db.features.findMany
      .mockResolvedValueOnce([row(2, 1), row(3)]) // granted
      .mockResolvedValueOnce([row(1)]); // parent of 2

    const tree = await service.listForUser(user);

    expect(names(tree)).toEqual([{ F1: ['F2'] }, 'F3']);
    expect(db.features.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          AND: [{ status: FEATURE_STATUS_ACTIVE, ...planOff }, grants],
        },
      }),
    );
    // parents pass the feature and plan checks but not the role check
    expect(db.features.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { status: FEATURE_STATUS_ACTIVE, ...planOff, id: { in: [1n] } },
      }),
    );
  });

  it('hides a branch whose parent fails the plan or status check', async () => {
    db.features.findMany
      .mockResolvedValueOnce([row(2, 1), row(3)])
      .mockResolvedValueOnce([]); // parent 1 filtered out by the query

    expect(names(await service.listForUser(user))).toEqual(['F3']);
  });

  it('skips the role and plan checks for a super admin', async () => {
    db.features.findMany.mockResolvedValueOnce([row(1), row(2, 1)]);

    const tree = await service.listForUser({ ...user, isSuperAdmin: true });

    expect(names(tree)).toEqual([{ F1: ['F2'] }]);
    expect(db.features.findMany).toHaveBeenCalledTimes(1);
    expect(db.features.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: FEATURE_STATUS_ACTIVE } }),
    );
  });

  it('skips the plan check for a user without a tenant', async () => {
    db.features.findMany.mockResolvedValueOnce([row(3)]);

    await service.listForUser({ ...user, tenantId: null });

    expect(db.features.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ status: FEATURE_STATUS_ACTIVE }, { OR: [shared, direct] }],
        },
      }),
    );
  });

  it('still shows direct grants to a user without a role', async () => {
    db.features.findMany.mockResolvedValueOnce([row(3)]);

    const tree = await service.listForUser({ ...user, roleId: null });

    expect(names(tree)).toEqual(['F3']);
    expect(db.features.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ status: FEATURE_STATUS_ACTIVE, ...planOff }, direct],
        },
      }),
    );
  });
});
