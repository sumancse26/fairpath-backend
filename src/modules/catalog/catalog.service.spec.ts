import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/types/auth.types.js';
import { FareRulesService } from './fare-rules/fare-rules.service.js';
import { LayoutTemplatesService } from './layout-templates/layout-templates.service.js';
import { ResourcesService } from './resources/resources.service.js';
import { createFareRuleSchema } from './dto/catalog.dto.js';

const user: AuthUser = {
  id: '10',
  email: 'a@t.com',
  fullName: 'A',
  phone: null,
  status: '15',
  isSuperAdmin: false,
  roleId: '2',
  roleName: 'Tenant Admin',
  tenantId: '1',
  tenantName: 'T',
  branchId: null,
};

const tenantAccess = { resolve: vi.fn().mockResolvedValue(1n) };
const access = {
  requireUser: vi.fn().mockReturnValue(user),
  audit: vi.fn().mockResolvedValue(undefined),
};
const lookups = {
  idOf: vi.fn(async (_g: string, code: string) => BigInt(code.length)),
  idsOf: vi.fn(),
  codesOf: vi.fn().mockResolvedValue(new Map()),
};

function makeCatalog(overrides: Record<string, unknown> = {}) {
  return {
    tenantFilter: (t?: bigint) => (t === undefined ? {} : { tenantId: t }),
    assertProductType: vi.fn().mockResolvedValue(undefined),
    assertOffering: vi.fn().mockResolvedValue({ id: 5n, productTypeId: 1n }),
    lock: vi.fn().mockResolvedValue(undefined),
    makerCheckerEnabled: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

const layoutRow = {
  id: 9n,
  tenantId: 1n,
  productTypeId: 1n,
  offeringId: 5n,
  name: 'L',
  totalCapacity: 36,
  version: 1,
  createdAt: new Date('2026-05-10T11:00:00Z'),
  status: { code: 'DRAFT' },
};

describe('LayoutTemplatesService.publish', () => {
  let tx: any;
  let db: any;

  const build = (catalog = makeCatalog()) => {
    tx = {
      layoutTemplate: {
        findFirst: vi.fn().mockResolvedValue(layoutRow),
        update: vi
          .fn()
          .mockResolvedValue({ ...layoutRow, status: { code: 'PUBLISHED' } }),
      },
      layoutCell: { count: vi.fn().mockResolvedValue(30) },
      approvalRequest: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 77n }),
      },
    };
    db = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
    return new LayoutTemplatesService(
      db,
      lookups as any,
      tenantAccess as any,
      access as any,
      catalog as any,
    );
  };

  beforeEach(() => vi.clearAllMocks());

  it('publishes immediately without maker-checker', async () => {
    const result: any = await build().publish(user, 9);
    expect(tx.layoutTemplate.update).toHaveBeenCalled();
    expect(tx.approvalRequest.create).not.toHaveBeenCalled();
    expect(result.status).toBe('PUBLISHED');
  });

  it('raises an approval request with maker-checker and leaves the DRAFT', async () => {
    const result: any = await build(
      makeCatalog({ makerCheckerEnabled: vi.fn().mockResolvedValue(true) }),
    ).publish(user, 9);
    expect(tx.layoutTemplate.update).not.toHaveBeenCalled();
    expect(tx.approvalRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 1n,
          makerId: 10n,
          payload: { layout_id: 9 },
        }),
      }),
    );
    expect(result).toMatchObject({
      status: 'DRAFT',
      approval_request_id: 77,
      approval_status: 'PENDING',
    });
  });

  it('reuses a pending approval request instead of raising another', async () => {
    const svc = build(
      makeCatalog({ makerCheckerEnabled: vi.fn().mockResolvedValue(true) }),
    );
    tx.approvalRequest.findFirst.mockResolvedValue({ id: 55n });
    const result: any = await svc.publish(user, 9);
    expect(tx.approvalRequest.create).not.toHaveBeenCalled();
    expect(result.approval_request_id).toBe(55);
  });

  it('returns a REJECTED layout to DRAFT when published for approval again', async () => {
    const svc = build(
      makeCatalog({ makerCheckerEnabled: vi.fn().mockResolvedValue(true) }),
    );
    tx.layoutTemplate.findFirst.mockResolvedValue({
      ...layoutRow,
      status: { code: 'REJECTED' },
    });
    tx.layoutTemplate.update.mockResolvedValue(layoutRow);
    const result: any = await svc.publish(user, 9);
    expect(tx.layoutTemplate.update).toHaveBeenCalled();
    expect(tx.approvalRequest.create).toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'DRAFT',
      approval_status: 'PENDING',
    });
  });

  it('turns a REJECTED layout back into a DRAFT when edited', async () => {
    const svc = build();
    db.lookupDtl = {
      findMany: vi.fn().mockResolvedValue([
        { id: 1n, code: 'SEAT', lookupMst: { code: 'CELL_TYPE' } },
        { id: 2n, code: 'STANDARD', lookupMst: { code: 'UNIT_TYPE' } },
        { id: 3n, code: 'WINDOW', lookupMst: { code: 'POSITION' } },
      ]),
    };
    tx.layoutTemplate.findFirst.mockResolvedValue({
      ...layoutRow,
      status: { code: 'REJECTED' },
    });
    tx.layoutTemplate.update.mockResolvedValue(layoutRow);
    tx.layoutCell.deleteMany = vi.fn();
    tx.layoutCell.create = vi.fn().mockResolvedValue({
      id: 1n,
      flagIds: [],
      cellType: { code: 'SEAT' },
      unitType: { code: 'STANDARD' },
      position: { code: 'WINDOW' },
      priceTier: { code: 'STANDARD' },
      sellMode: { code: 'WHOLE_ONLY' },
    });
    await svc.create(user, {
      template: { id: 9, product_type_id: 1, offering_id: 5, name: 'L' },
      cells: [
        {
          row_index: 0,
          col_index: 0,
          cell_type_id: 1,
          unit_type_id: 2,
          position_id: 3,
          label: 'A1',
          capacity: 1,
        },
      ],
    } as any);
    expect(tx.layoutTemplate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        // The idOf mock returns the code's length: DRAFT is 5.
        data: expect.objectContaining({ statusId: 5n }),
      }),
    );
  });

  it('refuses to publish a layout that is not a DRAFT', async () => {
    const svc = build();
    tx.layoutTemplate.findFirst.mockResolvedValue({
      ...layoutRow,
      status: { code: 'PUBLISHED' },
    });
    await expect(svc.publish(user, 9)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('propagates a permission refusal', async () => {
    const svc = build();
    tenantAccess.resolve.mockRejectedValueOnce(new ForbiddenException('no'));
    await expect(svc.publish(user, 9)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('ResourcesService.create', () => {
  it('rejects a duplicate identifier / registration number', async () => {
    const tx = {
      resource: { findFirst: vi.fn().mockResolvedValue({ identifier: 'X' }) },
    };
    const db = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const svc = new ResourcesService(
      db as any,
      lookups as any,
      tenantAccess as any,
      access as any,
      makeCatalog() as any,
    );
    await expect(
      svc.create(user, {
        product_type_id: 1,
        offering_id: 5,
        identifier: 'BUS-1',
        status: 'ACTIVE',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to register a RETIRED resource', async () => {
    const svc = new ResourcesService(
      {} as any,
      lookups as any,
      tenantAccess as any,
      access as any,
      makeCatalog() as any,
    );
    await expect(
      svc.create(user, {
        product_type_id: 1,
        offering_id: 5,
        identifier: 'BUS-1',
        status: 'RETIRED',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('FareRulesService.create', () => {
  const parse = (o: Record<string, unknown>) =>
    createFareRuleSchema.parse({
      offering_id: 5,
      component_type: 'BASE',
      amount: 180000,
      priority: 10,
      currency: 'bdt',
      ...o,
    });

  let tx: any;
  const build = () => {
    tx = {
      fareRule: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn(async ({ data }: any) => ({
          id: 100n,
          tenantId: data.tenantId,
          offeringId: data.offeringId,
          serviceLineId: data.serviceLineId,
          amount: data.amount,
          percent: data.percent,
          condition: data.condition,
          priority: data.priority,
          validFrom: data.validFrom,
          validTo: data.validTo,
          isActive: data.isActive,
          version: data.version,
          componentType: { code: 'BASE' },
          currency: { code: 'BDT' },
        })),
      },
    };
    const db = {
      $transaction: vi.fn(async (fn: any) => fn(tx)),
      currency: { findUnique: vi.fn().mockResolvedValue({ id: 1n }) },
      serviceLine: { findFirst: vi.fn() },
    };
    return new FareRulesService(
      db as any,
      lookups as any,
      tenantAccess as any,
      access as any,
      makeCatalog() as any,
    );
  };

  beforeEach(() => vi.clearAllMocks());

  it('creates version 1 and returns the API shape', async () => {
    const result: any = await build().create(user, parse({}));
    expect(result).toMatchObject({
      id: 100,
      amount: 180000,
      percent: null,
      currency: 'BDT',
      version: 1,
      supersedes: null,
    });
  });

  it('supersedes the active rule with the same identity', async () => {
    const svc = build();
    tx.fareRule.findFirst.mockResolvedValue({
      id: 90n,
      tenantId: 1n,
      offeringId: 5n,
      serviceLineId: null,
      amount: 100n,
      percent: 0,
      condition: {},
      priority: 10,
      validFrom: null,
      validTo: null,
      isActive: true,
      version: 3,
      componentType: { code: 'BASE' },
      currency: { code: 'BDT' },
    });
    const result: any = await svc.create(user, parse({}));
    expect(tx.fareRule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } }),
    );
    expect(result).toMatchObject({ version: 4, supersedes: 90 });
  });

  it('rejects a fare with no amount and no percent', async () => {
    await expect(
      build().create(user, parse({ component_type: 'TAX', amount: 0 })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects a BASE fare with a zero amount', async () => {
    await expect(
      build().create(user, parse({ amount: 0, percent: 5 })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects an active rule that already expired', async () => {
    await expect(
      build().create(user, parse({ valid_to: '2020-01-01T00:00:00Z' })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});
