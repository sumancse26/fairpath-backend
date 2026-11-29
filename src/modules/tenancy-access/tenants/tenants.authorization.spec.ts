import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { TenantsService } from './tenants.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';

const user = (over: Partial<AuthUser> = {}): AuthUser => ({
  id: '10',
  email: 'u@t.com',
  fullName: 'U',
  phone: null,
  status: '15',
  isSuperAdmin: false,
  roleId: '2',
  roleName: 'Tenant Admin',
  tenantId: '1',
  tenantName: 'T1',
  branchId: null,
  ...over,
});

describe('TenantsService platform authorization', () => {
  const db: any = {
    tenant: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  };
  const service = new TenantsService(db);

  it('rejects unauthenticated callers', async () => {
    await expect(
      service.createTenant({ name: 'X', plan_id: 1 } as any, undefined),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a non-super-admin regardless of any role cookie', async () => {
    await expect(
      service.createTenant({ name: 'X', plan_id: 1 } as any, user()),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.updateTenant({} as any, '1', user())).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getTenants({} as any, user())).rejects.toThrow(
      ForbiddenException,
    );
    expect(db.tenant.create).not.toHaveBeenCalled();
  });

  it('only shows tenant details to members or super admins', async () => {
    await expect(service.getTenantDetails('2', user())).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getTenantDetails('1', undefined)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
