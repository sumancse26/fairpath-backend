import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  businessDate,
  crewStatus,
  dayRange,
  maskPhone,
  revenueByCurrency,
  vehicleWarning,
} from './dashboard-rules.js';
import { DashboardService } from './dashboard.service.js';

describe('dashboard rules', () => {
  it('rolls the business day over at midnight in Dhaka', () => {
    expect(businessDate(new Date('2026-12-23T17:59:00Z'))).toBe('2026-12-23');
    expect(businessDate(new Date('2026-12-23T18:00:00Z'))).toBe('2026-12-24');
    expect(dayRange('2026-12-24')).toEqual({
      gte: new Date('2026-12-23T18:00:00Z'),
      lt: new Date('2026-12-24T18:00:00Z'),
    });
  });

  it('counts crew gaps per role, preferring the service line rule', () => {
    const rule = (
      serviceLineId: bigint | null,
      crewRoleId: bigint,
      minCount: number,
    ) => ({ productTypeId: 1n, serviceLineId, crewRoleId, minCount });

    const status = crewStatus(
      { productTypeId: 1n, serviceLineId: 7n },
      [rule(7n, 1n, 2), rule(null, 1n, 1), rule(null, 2n, 1), rule(8n, 3n, 5)],
      [1n, 2n, 2n],
    );

    expect(status).toEqual({ assigned: 3, required: 3, missing: 1 });
  });

  it('judges each document type by its latest copy', () => {
    const day = new Date('2026-12-24');
    const doc = (code: string, expiry: string) => ({
      docType: { code },
      expiryDate: new Date(expiry),
    });
    const trip = (...resourceDocuments: ReturnType<typeof doc>[]) => ({
      status: 'OPEN',
      supplyMode: 'PLATFORM_OWNED',
      resource: { resourceDocuments },
    });
    const renewed = [
      doc('FITNESS_CERT', '2020-01-01'),
      doc('FITNESS_CERT', '2028-01-01'),
    ];

    expect(vehicleWarning(trip(...renewed), day)).toBeNull();
    expect(
      vehicleWarning(trip(...renewed, doc('PERMIT', '2026-01-01')), day),
    ).toBe('permit expired on 2026-01-01');
  });

  it('warns only about trips that can still be acted on', () => {
    const day = new Date('2026-12-24');
    const bare = {
      status: 'OPEN',
      supplyMode: 'PLATFORM_OWNED',
      resource: null,
    };

    expect(vehicleWarning(bare, day)).toBe('No vehicle assigned');
    expect(vehicleWarning({ ...bare, status: 'DEPARTED' }, day)).toBeNull();
    expect(
      vehicleWarning({ ...bare, supplyMode: 'SUPPLIER_REALTIME' }, day),
    ).toBeNull();
  });

  it('never adds different currencies', () => {
    const row = { channel: 'COUNTER', bookings: 1 };
    expect(
      revenueByCurrency([
        { ...row, currency: 'BDT', amount: 100 },
        { ...row, currency: 'USD', amount: 5 },
        { ...row, currency: 'BDT', amount: 50 },
      ]),
    ).toEqual([
      { currency: 'BDT', amount: 150 },
      { currency: 'USD', amount: 5 },
    ]);
  });

  it('masks phone numbers', () => {
    expect(maskPhone('+8801712345689')).toBe('+88*********89');
    expect(maskPhone(null)).toBeNull();
  });
});

describe('DashboardService', () => {
  const user: AuthUser = {
    id: '10',
    email: 'staff@tenant.com',
    fullName: 'Staff',
    phone: null,
    status: '15',
    isSuperAdmin: false,
    roleId: '5',
    roleName: 'Finance Officer',
    tenantId: '1',
    tenantName: 'Tenant',
    branchId: null,
  };
  let db: any;
  let service: DashboardService;
  let held: string[];

  beforeEach(() => {
    held = [];
    db = {
      rolePermission: {
        findFirst: vi.fn(async ({ where }: any) =>
          held.includes(where.permission.code) ? { roleId: 5n } : null,
        ),
      },
      tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
      features: { findFirst: vi.fn().mockResolvedValue(null) },
      refund: { count: vi.fn().mockResolvedValue(3) },
    };
    const tenantAccess: any = {
      resolveTenant: vi.fn().mockResolvedValue(1n),
    };
    service = new DashboardService(db, tenantAccess);
  });

  it('leaves out every section the user may not see, without querying it', async () => {
    // No trip or booking tables on the fake: querying them would throw.
    const result = await service.get(user, { date: '2026-12-24' });

    expect(result).toEqual({
      date: '2026-12-24',
      trips: null,
      sales: null,
      refunds: null,
    });
    expect(db.refund.count).not.toHaveBeenCalled();
  });

  it('returns a permitted section for the caller company only', async () => {
    held = ['refund.approve'];

    const result = await service.get(user, {});

    expect(result.refunds).toEqual({ pending: 3 });
    expect(db.refund.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ tenantId: 1n }),
    });
  });
});
