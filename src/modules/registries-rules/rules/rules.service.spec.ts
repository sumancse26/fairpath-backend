import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { RulesService } from './rules.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CreateRuleDto } from '../dto/rule.dto.js';

const admin = { id: '9', isSuperAdmin: true } as unknown as AuthUser;
const tenantAdmin = {
  id: '5',
  isSuperAdmin: false,
  tenantId: '7',
  roleId: '2',
} as unknown as AuthUser;

const row = (over: Record<string, unknown> = {}) => ({
  id: 11n,
  tenantId: null,
  productTypeId: null,
  scopeId: 0n,
  priority: 10,
  condition: {},
  action: { fee: 'PERCENT', value: 2 },
  validFrom: null,
  validTo: null,
  version: 1,
  isActive: true,
  ruleType: { code: 'FEE' },
  scopeType: { code: 'PLATFORM' },
  ...over,
});

const dto = (over: Partial<CreateRuleDto> = {}): CreateRuleDto => ({
  rule_type: 'FEE',
  scope_type: 'PLATFORM',
  scope_id: 0,
  priority: 10,
  condition: {},
  action: { fee: 'PERCENT', value: 2 },
  is_active: true,
  ...over,
});

describe('RulesService.create', () => {
  const tx = {
    $executeRaw: vi.fn(),
    rule: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  };
  const db = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const lookups = { idOf: vi.fn(async () => 1n) };
  const tenantAccess = { resolve: vi.fn() };
  const access = {
    requireUser: vi.fn((u: AuthUser) => u),
    audit: vi.fn(),
  };
  let svc: RulesService;

  beforeEach(() => {
    vi.clearAllMocks();
    svc = new RulesService(
      db as never,
      lookups as never,
      tenantAccess as never,
      access as never,
    );
  });

  it('creates version 1 of a platform rule for a super admin', async () => {
    tenantAccess.resolve.mockResolvedValue(undefined);
    tx.rule.findFirst.mockResolvedValue(null);
    tx.rule.create.mockResolvedValue(row());

    const out = await svc.create(admin, dto());

    expect(tx.rule.create.mock.calls[0]![0].data).toMatchObject({
      tenantId: null,
      version: 1,
    });
    expect(out).toMatchObject({ id: 11, version: 1, supersedes: null });
    expect(access.audit.mock.calls[0]![1].action).toBe('CREATE');
  });

  it('supersedes the previous version', async () => {
    tenantAccess.resolve.mockResolvedValue(undefined);
    tx.rule.findFirst.mockResolvedValue(row({ id: 4n, version: 3 }));
    tx.rule.create.mockResolvedValue(row({ id: 12n, version: 4 }));

    const out = await svc.create(admin, dto());

    expect(tx.rule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } }),
    );
    expect(tx.rule.create.mock.calls[0]![0].data.version).toBe(4);
    expect(out.supersedes).toBe(4);
    expect(access.audit.mock.calls[0]![1].action).toBe('UPDATE');
  });

  it('refuses PLATFORM scope for tenant rules', async () => {
    tenantAccess.resolve.mockResolvedValue(7n);
    await expect(svc.create(tenantAdmin, dto())).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('refuses tenant-only scopes for platform rules', async () => {
    tenantAccess.resolve.mockResolvedValue(undefined);
    await expect(
      svc.create(admin, dto({ scope_type: 'BRANCH', scope_id: 3 })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects valid_to before valid_from', async () => {
    tenantAccess.resolve.mockResolvedValue(undefined);
    await expect(
      svc.create(
        admin,
        dto({
          valid_from: '2026-02-01T00:00:00Z',
          valid_to: '2026-01-01T00:00:00Z',
        }),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('propagates permission failures', async () => {
    tenantAccess.resolve.mockRejectedValue(new ForbiddenException());
    await expect(svc.create(tenantAdmin, dto())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('RulesService.create edge cases', () => {
  const tx = {
    $executeRaw: vi.fn(),
    rule: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  };
  const db = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    productType: { findUnique: vi.fn() },
  };
  const tenantAccess = { resolve: vi.fn(async () => undefined) };
  const access = { requireUser: vi.fn((u: AuthUser) => u), audit: vi.fn() };
  const svc = new RulesService(
    db as never,
    { idOf: vi.fn(async () => 1n) } as never,
    tenantAccess as never,
    access as never,
  );

  beforeEach(() => vi.clearAllMocks());

  it('rejects an active rule that is already expired', async () => {
    await expect(
      svc.create(admin, dto({ valid_to: '2020-01-01T00:00:00Z' })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects PRODUCT_TYPE scope that disagrees with product_type_id', async () => {
    await expect(
      svc.create(
        admin,
        dto({ scope_type: 'PRODUCT_TYPE', scope_id: 2, product_type_id: 3 }),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('keeps the old version active until a scheduled one starts', async () => {
    tx.rule.findFirst.mockResolvedValue(row({ id: 4n, version: 1 }));
    tx.rule.create.mockResolvedValue(row({ id: 5n, version: 2 }));
    const start = '2999-01-01T00:00:00Z';

    await svc.create(admin, dto({ valid_from: start }));

    const call = tx.rule.updateMany.mock.calls[0]![0];
    expect(call.data).toEqual({ validTo: new Date(start) });
  });
});
