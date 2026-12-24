import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { TenantsService } from './tenants.service.js';
import { createTenantSchema, updateTenantSchema } from '../dto/tenant.dto.js';
import type { AuthUser } from '../../auth/types/auth.types.js';

const admin = { id: '1', isSuperAdmin: true } as AuthUser;

const validUpdate = {
  plan_id: 3,
  name: 'SR Poribahon',
  status_id: 4,
  payment_model_id: 10,
  domain: null,
};

describe('tenant DTOs', () => {
  it('normalises and validates the domain', () => {
    const parse = (domain: unknown) =>
      createTenantSchema.safeParse({ plan_id: 1, name: 'X', domain });
    expect(parse(' Greenline.COM.bd ').data?.domain).toBe('greenline.com.bd');
    expect(parse('').success).toBe(true);
    expect(parse(null).success).toBe(true);
    expect(parse('https://greenline.com').success).toBe(false);
    expect(parse('green line.com').success).toBe(false);
    expect(parse('localhost').success).toBe(false);
  });

  it('trims the name and caps it at 100 characters', () => {
    expect(
      createTenantSchema.parse({ plan_id: 1, name: '  Padma  ' }).name,
    ).toBe('Padma');
    expect(
      createTenantSchema.safeParse({ plan_id: 1, name: 'a'.repeat(101) })
        .success,
    ).toBe(false);
    expect(
      createTenantSchema.safeParse({ plan_id: 1, name: '   ' }).success,
    ).toBe(false);
  });

  it('accepts an optional version on update', () => {
    expect(
      updateTenantSchema.safeParse({ ...validUpdate, version: 2 }).success,
    ).toBe(true);
    expect(
      updateTenantSchema.safeParse({ ...validUpdate, version: 0 }).success,
    ).toBe(false);
  });
});

describe('TenantsService.updateTenant', () => {
  const db: any = {
    tenant: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    plan: { findUnique: vi.fn() },
    lookupDtl: { findFirst: vi.fn() },
    productType: { count: vi.fn() },
    tenantProductType: { updateMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  };
  const service = new TenantsService(db);

  beforeEach(() => {
    vi.resetAllMocks();
    db.$transaction.mockImplementation((run: any) => run(db));
    db.tenant.findUnique.mockResolvedValue({ id: 5n, version: 1 });
    db.tenant.findFirst.mockResolvedValue(null);
    db.tenant.updateMany.mockResolvedValue({ count: 1 });
    db.tenant.findUniqueOrThrow.mockResolvedValue({
      id: 5n,
      planId: 3n,
      name: 'SR Poribahon',
    });
    db.plan.findUnique.mockResolvedValue({ id: 3n });
    db.lookupDtl.findFirst.mockImplementation(({ where }: any) => ({
      id: where.id,
    }));
  });

  it('saves and bumps the version', async () => {
    await service.updateTenant(validUpdate as any, '5', admin);
    expect(db.tenant.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 5n, version: 1 },
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    );
  });

  it('leaves product types alone when none are sent', async () => {
    await service.updateTenant(validUpdate as any, '5', admin);
    expect(db.tenantProductType.updateMany).not.toHaveBeenCalled();
    expect(db.tenantProductType.upsert).not.toHaveBeenCalled();
  });

  it('enables the listed product types and disables the others', async () => {
    db.productType.count.mockResolvedValue(2);
    await service.updateTenant(
      { ...validUpdate, tenant_product_type_id: [1, 2] } as any,
      '5',
      admin,
    );
    expect(db.tenantProductType.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 5n, productTypeId: { notIn: [1n, 2n] } },
      data: { isActive: false },
    });
    expect(db.tenantProductType.upsert).toHaveBeenCalledTimes(2);
  });

  it('rejects a stale version the editor loaded', async () => {
    await expect(
      service.updateTenant({ ...validUpdate, version: 7 } as any, '5', admin),
    ).rejects.toThrow(ConflictException);
    expect(db.tenant.updateMany).not.toHaveBeenCalled();
  });

  it('rejects when a concurrent save won the race', async () => {
    db.tenant.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.updateTenant(validUpdate as any, '5', admin),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects a name or domain used by another tenant, excluding itself', async () => {
    db.tenant.findFirst.mockResolvedValue({ id: 6n, name: 'Other' });
    await expect(
      service.updateTenant(
        { ...validUpdate, domain: 'other.com' } as any,
        '5',
        admin,
      ),
    ).rejects.toThrow(/domain already exists/);
    expect(db.tenant.findFirst.mock.calls[0][0].where.id).toEqual({ not: 5n });
  });

  it('rejects a status or payment model from the wrong lookup group', async () => {
    db.lookupDtl.findFirst.mockResolvedValue(null);
    await expect(
      service.updateTenant(validUpdate as any, '5', admin),
    ).rejects.toThrow(BadRequestException);
  });

  it('404s for an unknown tenant', async () => {
    db.tenant.findUnique.mockResolvedValue(null);
    await expect(
      service.updateTenant(validUpdate as any, '5', admin),
    ).rejects.toThrow(NotFoundException);
  });
});
