import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApprovalRequestsService } from './approval-requests.service.js';
import {
  approvalRequestListQuerySchema,
  createApprovalRequestSchema,
} from '../dto/approval-request.dto.js';
import type { AuthUser } from '../../auth/types/auth.types.js';

describe('ApprovalRequestsService', () => {
  let service: ApprovalRequestsService;
  let mockDb: any;
  let membership: { tenantId: bigint | null; roleId: bigint } | null;
  let grantedPermissions: Set<string>;

  const baseUser: AuthUser = {
    id: '10',
    email: 'maker@tenant1.com',
    fullName: 'Maker',
    phone: null,
    status: '15',
    isSuperAdmin: false,
    roleId: '2',
    roleName: 'Tenant Admin',
    tenantId: '1',
    tenantName: 'Tenant One',
    branchId: null,
  };
  const checkerUser: AuthUser = { ...baseUser, id: '20' };
  const superAdmin: AuthUser = {
    ...baseUser,
    id: '1',
    isSuperAdmin: true,
    tenantId: null,
  };

  /** Seeded lookup rows, by code; the mock resolves both directions. */
  const LOOKUP_IDS: Record<string, bigint> = {
    PENDING: 1n,
    APPROVED: 2n,
    REJECTED: 3n,
    REFUND_OVER_LIMIT: 10n,
    LAYOUT_PUBLISH: 11n,
    DRAFT: 30n,
    PUBLISHED: 31n,
    LAYOUT_REJECTED: 32n,
    STAFF: 20n,
    CREATE: 21n,
    APPROVE: 22n,
    REJECT: 23n,
    APPROVAL_REQUEST: 24n,
  };
  const codeOf = (id: bigint) =>
    Object.keys(LOOKUP_IDS).find((code) => LOOKUP_IDS[code] === id);

  const row = (over: Record<string, unknown> = {}) => ({
    id: 5n,
    tenantId: 1n,
    makerId: 10n,
    checkerId: null,
    payload: { amount: 9000 },
    reviewedAt: null,
    actionTypeId: LOOKUP_IDS.REFUND_OVER_LIMIT,
    statusId: LOOKUP_IDS.PENDING,
    ...over,
  });

  beforeEach(() => {
    membership = { tenantId: 1n, roleId: 2n };
    grantedPermissions = new Set(['approval.request', 'approval.review']);

    const tx = {
      approvalRequest: {
        create: vi.fn().mockResolvedValue(row()),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn(),
      },
      auditLog: { create: vi.fn() },
      layoutTemplate: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };

    mockDb = {
      tx,
      membership: { findFirst: vi.fn(async () => membership) },
      tenant: { findUnique: vi.fn().mockResolvedValue({ id: 1n }) },
      rolePermission: {
        findFirst: vi.fn(async ({ where }: any) =>
          grantedPermissions.has(where.permission.code)
            ? { roleId: where.roleId }
            : null,
        ),
      },
      features: { findFirst: vi.fn().mockResolvedValue(null) },
      tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
      lookupDtl: {
        findFirst: vi.fn(async ({ where }: any) => {
          // REJECTED exists in two groups, so it needs the group to resolve.
          const code =
            where.lookupMst.code === 'LAYOUT_STATUS' &&
            where.code === 'REJECTED'
              ? 'LAYOUT_REJECTED'
              : where.code;
          return LOOKUP_IDS[code] !== undefined
            ? { id: LOOKUP_IDS[code] }
            : null;
        }),
        findUnique: vi.fn(async ({ where }: any) =>
          codeOf(where.id) ? { code: codeOf(where.id) } : null,
        ),
      },
      approvalRequest: {
        count: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    service = new ApprovalRequestsService(mockDb);
  });

  describe('who sees which requests', () => {
    const listed = async (...permissions: string[]) => {
      grantedPermissions = new Set(permissions);
      mockDb.approvalRequest.count.mockResolvedValue(0);
      mockDb.approvalRequest.findMany.mockResolvedValue([]);
      await service.list(
        { page: 1, limit: 20, sort: 'id:desc' },
        '1',
        baseUser,
      );
      return mockDb.approvalRequest.findMany.mock.calls[0][0].where;
    };

    it('shows someone who only raises requests their own', async () => {
      expect(await listed('approval.request')).toMatchObject({ makerId: 10n });
    });

    it('shows a reviewer all of them', async () => {
      expect(await listed('approval.review')).not.toHaveProperty('makerId');
    });

    it('refuses someone with neither permission', async () => {
      await expect(listed()).rejects.toThrow(ForbiddenException);
    });
  });

  describe('DTO schemas', () => {
    it('rejects unknown action types', () => {
      expect(
        createApprovalRequestSchema.safeParse({ action_type: 'NOPE' }).success,
      ).toBe(false);
    });

    it('applies list defaults', () => {
      expect(approvalRequestListQuerySchema.parse({})).toMatchObject({
        page: 1,
        limit: 20,
        sort: 'id:desc',
      });
    });
  });

  describe('create', () => {
    const payload = {
      action_type: 'REFUND_OVER_LIMIT' as const,
      payload: { amount: 9000 },
    };

    it('requires authentication', async () => {
      await expect(
        service.create(payload, undefined, undefined, undefined),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects users without approval.request permission', async () => {
      grantedPermissions.delete('approval.request');
      await expect(
        service.create(payload, undefined, undefined, baseUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it('requires a tenant for super admins without a cookie', async () => {
      membership = null;
      await expect(
        service.create(payload, undefined, undefined, superAdmin),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('creates a pending request and writes an audit entry', async () => {
      const result = await service.create(
        payload,
        undefined,
        undefined,
        baseUser,
      );

      expect(result).toMatchObject({
        id: 5,
        tenant_id: 1,
        maker_id: 10,
        checker_id: null,
        action_type: 'REFUND_OVER_LIMIT',
        status: 'PENDING',
        reviewed_at: null,
      });
      expect(mockDb.tx.approvalRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tenantId: 1n, makerId: 10n }),
        }),
      );
      expect(mockDb.tx.auditLog.create).toHaveBeenCalledTimes(1);
    });

    it('lets a super admin create for the cookie tenant', async () => {
      membership = null;
      await service.create(payload, '1', undefined, superAdmin);
      expect(mockDb.tx.approvalRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tenantId: 1n, makerId: 1n }),
        }),
      );
    });
  });

  describe('list', () => {
    const query = approvalRequestListQuerySchema.parse({});

    it('scopes to the user tenant and filters by status', async () => {
      mockDb.approvalRequest.count.mockResolvedValue(1);
      mockDb.approvalRequest.findMany.mockResolvedValue([row()]);

      const result = await service.list(
        { ...query, status: 'pending' },
        undefined,
        baseUser,
      );

      expect(mockDb.approvalRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: 1n, statusId: LOOKUP_IDS.PENDING },
        }),
      );
      expect(result.meta).toEqual({
        total: 1,
        page: 1,
        limit: 20,
        pages: 1,
        can_request: true,
      });
      expect(result.data[0]?.status).toBe('PENDING');
    });

    it('returns an empty page for an unknown status without querying', async () => {
      const result = await service.list(
        { ...query, status: 'nope' },
        undefined,
        baseUser,
      );
      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, pages: 1, can_request: true },
      });
      expect(mockDb.approvalRequest.findMany).not.toHaveBeenCalled();
    });

    describe('can_request', () => {
      const requestFlag = async (user: AuthUser) => {
        mockDb.approvalRequest.count.mockResolvedValue(0);
        mockDb.approvalRequest.findMany.mockResolvedValue([]);
        return (await service.list(query, undefined, user)).meta.can_request;
      };

      it('is true with approval.request in a tenant', async () => {
        expect(await requestFlag(baseUser)).toBe(true);
      });

      it('is false without approval.request', async () => {
        grantedPermissions.delete('approval.request');
        expect(await requestFlag(baseUser)).toBe(false);
      });

      it('is false for a super admin with no tenant (create needs one)', async () => {
        membership = null;
        expect(await requestFlag(superAdmin)).toBe(false);
      });
    });

    it('caches lookups across requests', async () => {
      mockDb.approvalRequest.count.mockResolvedValue(1);
      mockDb.approvalRequest.findMany.mockResolvedValue([row()]);

      await service.list({ ...query, status: 'pending' }, undefined, baseUser);
      await service.list({ ...query, status: 'pending' }, undefined, baseUser);
      expect(mockDb.lookupDtl.findFirst).toHaveBeenCalledTimes(1);
      expect(mockDb.lookupDtl.findUnique).toHaveBeenCalledTimes(2); // 2 codes
    });

    describe('names and can_decide', () => {
      const listed = async (
        user: AuthUser,
        over: Record<string, unknown> = {},
      ) => {
        mockDb.approvalRequest.count.mockResolvedValue(1);
        mockDb.approvalRequest.findMany.mockResolvedValue([
          row({ maker: { fullName: 'Maker' }, checker: null, ...over }),
        ]);
        return (await service.list(query, undefined, user)).data[0];
      };

      // A checker role (5), not an admin: the maker (10) and another checker (20).
      const maker: AuthUser = {
        ...baseUser,
        roleId: '5',
        roleName: 'Finance Manager',
      };
      const checker: AuthUser = { ...maker, id: '20' };

      it('joins the maker and checker names', async () => {
        const item = await listed(checker);
        expect(mockDb.approvalRequest.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            include: {
              maker: { select: { fullName: true } },
              checker: { select: { fullName: true } },
            },
          }),
        );
        expect(item).toMatchObject({ maker_name: 'Maker', checker_name: null });
      });

      it('lets a checker decide someone else’s pending request', async () => {
        expect((await listed(checker))?.can_decide).toBe(true);
      });

      it('stops a non-admin maker from deciding their own request', async () => {
        expect((await listed(maker))?.can_decide).toBe(false);
      });

      it('lets a tenant admin decide their own request', async () => {
        expect((await listed(baseUser))?.can_decide).toBe(true); // role 2
      });

      it('is false without approval.review', async () => {
        grantedPermissions.delete('approval.review');
        expect((await listed(checker))?.can_decide).toBe(false);
      });

      it('is false once decided', async () => {
        expect(
          (await listed(checker, { statusId: LOOKUP_IDS.APPROVED }))
            ?.can_decide,
        ).toBe(false);
      });
    });

    it('lets a super admin list across tenants', async () => {
      membership = null;
      mockDb.approvalRequest.count.mockResolvedValue(0);
      mockDb.approvalRequest.findMany.mockResolvedValue([]);

      await service.list(query, undefined, superAdmin);
      expect(mockDb.approvalRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });
  });

  describe('listCheckers', () => {
    it('returns staff holding approval.review in the user tenant', async () => {
      mockDb.membership.findMany = vi.fn().mockResolvedValue([
        {
          tenantId: 1n,
          staffUser: { id: 20n, fullName: 'Checker', email: 'c@t1.com' },
          role: { id: 2n, name: 'Tenant Admin' },
        },
      ]);

      const result = await service.listCheckers(undefined, baseUser);

      expect(mockDb.membership.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: 1n }),
        }),
      );
      expect(result).toEqual([
        {
          id: 20,
          full_name: 'Checker',
          email: 'c@t1.com',
          tenant_id: 1,
          role_id: 2,
          role_name: 'Tenant Admin',
        },
      ]);
    });
  });

  describe('decide', () => {
    beforeEach(() => {
      mockDb.approvalRequest.findUnique.mockResolvedValue(row());
      mockDb.tx.approvalRequest.findUniqueOrThrow.mockResolvedValue(
        row({
          checkerId: 20n,
          statusId: LOOKUP_IDS.APPROVED,
          reviewedAt: new Date('2026-11-29T10:00:00Z'),
        }),
      );
    });

    it('approves a pending request', async () => {
      const result = await service.decide(
        '5',
        'APPROVED',
        undefined,
        undefined,
        undefined,
        checkerUser,
      );

      expect(result).toMatchObject({
        checker_id: 20,
        status: 'APPROVED',
        reviewed_at: '2026-11-29T10:00:00.000Z',
      });
      expect(mockDb.tx.approvalRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ checkerId: 20n }),
        }),
      );
      expect(mockDb.tx.auditLog.create).toHaveBeenCalledTimes(1);
    });

    it('lets an admin decide their own request', async () => {
      const result = await service.decide(
        '5',
        'APPROVED',
        undefined,
        undefined,
        undefined,
        baseUser,
      );
      expect(result.status).toBe('APPROVED');
    });

    it('forbids a non-admin maker from deciding their own request', async () => {
      const operationsManager: AuthUser = { ...baseUser, roleId: '3' };
      await expect(
        service.decide(
          '5',
          'APPROVED',
          undefined,
          undefined,
          undefined,
          operationsManager,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockDb.tx.approvalRequest.updateMany).not.toHaveBeenCalled();
    });

    it('rejects users without approval.review permission', async () => {
      grantedPermissions.delete('approval.review');
      await expect(
        service.decide(
          '5',
          'REJECTED',
          'no',
          undefined,
          undefined,
          checkerUser,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns 404 for an unknown request', async () => {
      mockDb.approvalRequest.findUnique.mockResolvedValue(null);
      await expect(
        service.decide(
          '9',
          'APPROVED',
          undefined,
          undefined,
          undefined,
          checkerUser,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('forbids deciding another tenant’s request', async () => {
      mockDb.approvalRequest.findUnique.mockResolvedValue(
        row({ tenantId: 2n }),
      );
      await expect(
        service.decide(
          '5',
          'APPROVED',
          undefined,
          undefined,
          undefined,
          checkerUser,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('conflicts when the request is no longer pending', async () => {
      mockDb.approvalRequest.findUnique.mockResolvedValue(
        row({ statusId: LOOKUP_IDS.APPROVED }),
      );
      await expect(
        service.decide(
          '5',
          'REJECTED',
          undefined,
          undefined,
          undefined,
          checkerUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    describe('LAYOUT_PUBLISH', () => {
      const layoutRequest = () =>
        row({
          actionTypeId: LOOKUP_IDS.LAYOUT_PUBLISH,
          payload: { layout_id: 9 },
        });
      const decideAs = (decision: 'APPROVED' | 'REJECTED') =>
        service.decide(
          '5',
          decision,
          undefined,
          undefined,
          undefined,
          checkerUser,
        );

      beforeEach(() => {
        mockDb.approvalRequest.findUnique.mockResolvedValue(layoutRequest());
      });

      it('publishes the DRAFT layout when approved', async () => {
        await decideAs('APPROVED');
        expect(mockDb.tx.layoutTemplate.updateMany).toHaveBeenCalledWith({
          where: { id: 9n, tenantId: 1n, statusId: LOOKUP_IDS.DRAFT },
          data: { statusId: LOOKUP_IDS.PUBLISHED },
        });
      });

      it('marks the DRAFT layout REJECTED when rejected', async () => {
        await decideAs('REJECTED');
        expect(mockDb.tx.layoutTemplate.updateMany).toHaveBeenCalledWith({
          where: { id: 9n, tenantId: 1n, statusId: LOOKUP_IDS.DRAFT },
          data: { statusId: LOOKUP_IDS.LAYOUT_REJECTED },
        });
      });

      it('still rejects when the layout is no longer a DRAFT', async () => {
        mockDb.tx.layoutTemplate.updateMany.mockResolvedValue({ count: 0 });
        await expect(decideAs('REJECTED')).resolves.toBeDefined();
      });

      it('conflicts when the layout is no longer a DRAFT', async () => {
        mockDb.tx.layoutTemplate.updateMany.mockResolvedValue({ count: 0 });
        await expect(decideAs('APPROVED')).rejects.toThrow(ConflictException);
      });
    });

    it('conflicts when another checker decided concurrently', async () => {
      mockDb.tx.approvalRequest.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.decide(
          '5',
          'APPROVED',
          undefined,
          undefined,
          undefined,
          checkerUser,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });
});
