import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../../../database/database.service.js';
import type { AuthService } from '../../auth/auth.service.js';
import { StaffUsersService } from './staff-users.service.js';

type Creator = { userId: string; roleId: bigint | null; tenantId: bigint };
type Check = {
  assertRoleWithinOwnAccess(roleId: bigint, creator: Creator): Promise<void>;
};

const creator: Creator = { userId: '7', roleId: 5n, tenantId: 1n };

/** The caller holds `held`; the role being assigned carries the rest. */
function service(
  held: string[],
  role: { name?: string; permissions?: string[]; screens?: string[] },
) {
  const db = {
    role: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        name: role.name ?? 'Clerk',
        rolePermissions: (role.permissions ?? []).map((code) => ({
          permission: { code },
        })),
        roleFeatures: [{ featureId: 1n }],
        tenantOverrides: [],
      }),
    },
    features: {
      findMany: vi
        .fn()
        .mockResolvedValue(
          (role.screens ?? []).map((permissionCode) => ({ permissionCode })),
        ),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    rolePermission: {
      findFirst: vi.fn(
        ({ where }: { where: { permission: { code: string } } }) =>
          Promise.resolve(
            held.includes(where.permission.code) ? { roleId: 5n } : null,
          ),
      ),
    },
    tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  return new StaffUsersService(
    db as unknown as DatabaseService,
    {} as AuthService,
  ) as unknown as Check;
}

describe('assigning a role without being Tenant Admin', () => {
  const held = ['staff.manage', 'booking.read'];

  it('allows a role within the caller’s own access', async () => {
    await expect(
      service(held, {
        permissions: ['booking.read'],
      }).assertRoleWithinOwnAccess(9n, creator),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['Tenant Admin', { name: 'Tenant Admin' }],
    ['an extra permission', { permissions: ['refund.approve'] }],
    ['an extra screen', { screens: ['refund.approve'] }],
  ])('refuses %s', async (_, role) => {
    await expect(
      service(held, role).assertRoleWithinOwnAccess(9n, creator),
    ).rejects.toThrow(ForbiddenException);
  });
});

/** Far enough into createStaffUser to see whether anything would be written. */
function creating(creatorRole: string) {
  const db = {
    staffUser: {
      findUnique: vi.fn().mockResolvedValue({
        memberships: [
          {
            tenantId: 1n,
            roleId: 5n,
            status: { code: 'ACTIVE' },
            role: { name: creatorRole, isSystem: true, tenantId: null },
          },
        ],
      }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    tenant: { findUnique: vi.fn().mockResolvedValue({ id: 1n }) },
    lookupDtl: {
      findUnique: vi
        .fn()
        .mockResolvedValue({ id: 10n, lookupMst: { code: 'STAFF_STATUS' } }),
    },
    role: {
      findUnique: vi.fn().mockResolvedValue({ id: 2n, tenantId: null }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        name: 'Tenant Admin',
        rolePermissions: [],
        roleFeatures: [],
        tenantOverrides: [],
      }),
    },
    rolePermission: {
      findFirst: vi.fn().mockResolvedValue({ roleId: 5n }),
    },
    tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn().mockRejectedValue(new Error('reached the write')),
  };
  const run = new StaffUsersService(
    db as unknown as DatabaseService,
    {} as AuthService,
  ).createStaffUser(
    {
      tenant_id: 1,
      email: 'new@example.com',
      phone: '+8801700000001',
      full_name: 'New Person',
      password: 'Str0ng-pass!',
      status: 10,
      role_id: 2,
    } as never,
    { id: '7', tenantId: '1', isSuperAdmin: false } as never,
  );
  return { db, run };
}

describe('createStaffUser role check', () => {
  it('stops a staff.manage holder creating a Tenant Admin', async () => {
    const { db, run } = creating('Clerk');
    await expect(run).rejects.toThrow(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('lets a Tenant Admin create one', async () => {
    const { db, run } = creating('Tenant Admin');
    await expect(run).rejects.toThrow('reached the write');
    expect(db.$transaction).toHaveBeenCalledOnce();
  });
});

/** Caller 7 (role 5, holds staff.manage) acting on account 9. */
function controlling(
  callerRole: string,
  target: { tenantId?: bigint; role?: string } | null,
) {
  const tenantId = target?.tenantId ?? 1n;
  const db = {
    staffUser: {
      findUnique: vi.fn(({ where }: { where: { id: bigint } }) =>
        Promise.resolve(
          where.id === 9n
            ? target && {
                tenantId,
                memberships: [{ tenantId, roleId: 2n, statusId: 20n }],
              }
            : {
                memberships: [
                  {
                    tenantId: 1n,
                    roleId: 5n,
                    status: { code: 'ACTIVE' },
                    role: { name: callerRole, isSystem: true, tenantId: null },
                  },
                ],
              },
        ),
      ),
      update: vi.fn(),
    },
    role: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        name: target?.role ?? 'Clerk',
        rolePermissions: [],
        roleFeatures: [],
        tenantOverrides: [],
      }),
    },
    features: { findMany: vi.fn().mockResolvedValue([]) },
    rolePermission: { findFirst: vi.fn().mockResolvedValue({ roleId: 5n }) },
    tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  const auth = { endSessions: vi.fn() };
  const run = new StaffUsersService(
    db as unknown as DatabaseService,
    auth as unknown as AuthService,
  ).resetPassword(9, 'Str0ng-pass!', {
    id: '7',
    tenantId: '1',
    isSuperAdmin: false,
  } as never);
  return { db, auth, run };
}

describe('resetting another account', () => {
  it('works on an account with no more access, and ends its sessions', async () => {
    const { auth, run } = controlling('Clerk', {});
    await run;
    expect(auth.endSessions).toHaveBeenCalledWith('9');
  });

  it.each([
    ['a Tenant Admin', { role: 'Tenant Admin' }, ForbiddenException],
    ['an account of another company', { tenantId: 2n }, NotFoundException],
  ])('refuses %s', async (_, target, error) => {
    const { db, run } = controlling('Clerk', target);
    await expect(run).rejects.toThrow(error);
    expect(db.staffUser.update).not.toHaveBeenCalled();
  });
});
