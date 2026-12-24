import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { hasPermission } from './effective-access.js';
import { FeatureAccessService } from './feature-access.service.js';

const admin: AuthUser = {
  id: '10',
  email: 'admin@tenant.com',
  fullName: 'Admin',
  phone: null,
  status: '15',
  isSuperAdmin: false,
  roleId: '2',
  roleName: 'Tenant Admin',
  tenantId: '1',
  tenantName: 'Tenant',
  branchId: null,
};
const superAdmin: AuthUser = { ...admin, isSuperAdmin: true, tenantId: null };

describe('FeatureAccessService', () => {
  let db: any;
  let service: FeatureAccessService;
  /** Features the acting user holds. */
  let held: bigint[];
  const target = (features: bigint[] = []) => ({
    id: 20n,
    fullName: 'Clerk',
    userFeatures: features.map((featureId) => ({ featureId })),
    memberships: [],
  });

  beforeEach(() => {
    held = [1n, 2n];
    db = {
      rolePermission: {
        findFirst: vi.fn().mockResolvedValue({ roleId: 2n }),
        deleteMany: vi.fn(),
      },
      features: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn(async () => held.map((id) => ({ id }))),
        count: vi.fn(async ({ where }: any) => where.id.in.length),
      },
      role: { findFirst: vi.fn() },
      staffUser: { findFirst: vi.fn().mockResolvedValue(target()) },
      roleFeatures: { deleteMany: vi.fn(), createMany: vi.fn() },
      tenantRoleFeatures: {
        findFirst: vi.fn().mockResolvedValue(null),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
      userFeatures: { deleteMany: vi.fn(), createMany: vi.fn() },
      $transaction: vi.fn(),
    };
    service = new FeatureAccessService(db);
  });

  it('writes only what changed for a user', async () => {
    db.staffUser.findFirst.mockResolvedValue(target([1n]));

    await service.setUserFeatures(20, { feature_ids: [2] }, admin);

    expect(db.userFeatures.deleteMany).toHaveBeenCalledWith({
      where: { staffUserId: 20n, featureId: { in: [1n] } },
    });
    expect(db.userFeatures.createMany).toHaveBeenCalledWith({
      data: [{ staffUserId: 20n, featureId: 2n, createdById: 10n }],
      skipDuplicates: true,
    });
  });

  it('looks for the target only inside the caller tenant', async () => {
    db.staffUser.findFirst.mockResolvedValue(null);

    await expect(
      service.setUserFeatures(99, { feature_ids: [1] }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.staffUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 99n, tenantId: 1n } }),
    );
  });

  it('refuses to grant a feature the caller does not hold', async () => {
    await expect(
      service.setUserFeatures(20, { feature_ids: [9] }, admin),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to remove a feature the caller does not hold', async () => {
    db.staffUser.findFirst.mockResolvedValue(target([9n]));

    await expect(
      service.setUserFeatures(20, { feature_ids: [] }, admin),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps an unheld grant that is sent back unchanged', async () => {
    db.staffUser.findFirst.mockResolvedValue(target([9n]));

    await service.setUserFeatures(20, { feature_ids: [9, 1] }, admin);

    expect(db.$transaction).toHaveBeenCalled();
  });

  it('refuses a caller without role.manage', async () => {
    db.rolePermission.findFirst.mockResolvedValue(null);

    await expect(service.listRoles(admin)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  /** A role holding screens 1 and 2; `codes` maps screen id to permission. */
  const roleWithScreens = (codes: Record<string, string>) => {
    db.role.findFirst.mockResolvedValue({
      id: 4n,
      tenantId: 1n,
      name: 'Custom',
      isSystem: false,
      roleFeatures: [{ featureId: 1n }, { featureId: 2n }],
      tenantOverrides: [],
    });
    db.features.findMany.mockImplementation(async ({ where }: any) =>
      where.id
        ? where.id.in.map((id: bigint) => ({
            permissionCode: codes[id.toString()],
          }))
        : held.map((id) => ({ id })),
    );
  };

  it('takes the permission away with the last screen that carries it', async () => {
    roleWithScreens({ 1: 'settlement.manage', 2: 'trip.read' });

    await service.setRoleFeatures(4, { feature_ids: [2] }, admin);

    expect(db.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: {
        roleId: 4n,
        permission: { code: { in: ['settlement.manage'] } },
      },
    });
  });

  it('keeps a permission another remaining screen carries', async () => {
    roleWithScreens({ 1: 'catalog.read', 2: 'catalog.read' });

    await service.setRoleFeatures(4, { feature_ids: [2] }, admin);

    expect(db.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: { roleId: 4n, permission: { code: { in: [] } } },
    });
  });

  const systemRole = (name: string, features: bigint[]) =>
    db.role.findFirst.mockResolvedValue({
      id: 4n,
      tenantId: null,
      name,
      isSystem: true,
      roleFeatures: features.map((featureId) => ({ featureId })),
      tenantOverrides: [],
    });

  it('records a tenant admin change to a shared role for their company only', async () => {
    systemRole('Finance Officer', [1n]);

    await service.setRoleFeatures(4, { feature_ids: [2] }, admin);

    const row = { tenantId: 1n, roleId: 4n, createdById: 10n };
    expect(db.tenantRoleFeatures.createMany).toHaveBeenCalledWith({
      data: [
        { ...row, featureId: 2n, isGranted: true },
        { ...row, featureId: 1n, isGranted: false },
      ],
    });
    expect(db.rolePermission.deleteMany).not.toHaveBeenCalled();
    expect(db.roleFeatures.deleteMany).not.toHaveBeenCalled();
    expect(db.roleFeatures.createMany).not.toHaveBeenCalled();
  });

  it('keeps the Tenant Admin role for super admins', async () => {
    systemRole('Tenant Admin', [1n]);

    await expect(
      service.setRoleFeatures(4, { feature_ids: [] }, admin),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a super admin change the shared role itself', async () => {
    systemRole('Tenant Admin', []);

    await service.setRoleFeatures(4, { feature_ids: [1] }, superAdmin);

    expect(db.roleFeatures.createMany).toHaveBeenCalledWith({
      data: [{ roleId: 4n, featureId: 1n }],
      skipDuplicates: true,
    });
    expect(db.tenantRoleFeatures.createMany).not.toHaveBeenCalled();
  });
});

describe('hasPermission', () => {
  const subject = { userId: '10', roleId: '3', tenantId: '1' };
  const db = (onRole: boolean, viaFeature: boolean): any => ({
    rolePermission: {
      findFirst: vi.fn().mockResolvedValue(onRole ? { roleId: 3n } : null),
    },
    features: {
      findFirst: vi.fn().mockResolvedValue(viaFeature ? { id: 1n } : null),
    },
    tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
  });

  it('accepts a permission held on the role', async () => {
    expect(await hasPermission(db(true, false), subject, 'trip.read')).toBe(
      true,
    );
  });

  it('ignores a role permission the company has taken away', async () => {
    const fake = db(true, false);
    fake.tenantRoleFeatures.findFirst.mockResolvedValue({ featureId: 1n });

    expect(await hasPermission(fake, subject, 'trip.read')).toBe(false);
  });

  it('accepts a permission carried by a granted feature', async () => {
    const fake = db(false, true);

    expect(await hasPermission(fake, subject, 'trip.read')).toBe(true);
    const [{ where }] = fake.features.findFirst.mock.calls[0];
    expect(where.AND[0]).toHaveProperty('NOT'); // plan-off features do not count
    expect(where.AND[2]).toEqual({ permissionCode: 'trip.read' });
  });

  it('refuses when neither grants it', async () => {
    expect(await hasPermission(db(false, false), subject, 'trip.read')).toBe(
      false,
    );
  });
});
