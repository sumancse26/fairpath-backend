import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { LedgerService } from '../common/ledger.service.js';
import { settlementLedger } from '../common/ledger.js';
import type {
  GenerateSettlementDto,
  SettlementListQuery,
} from '../dto/booking.dto.js';
import { OPERATING_OFFSET_MINUTES } from '../../operations-allocation/trips/trip-generation.js';
import {
  cycleClosed,
  cyclesOverlap,
  settlementAmounts,
  settlementProblem,
} from './settlement-math.js';

const DEFAULT_COMMISSION_PERCENT = 5;

const SELECT = {
  id: true,
  tenantId: true,
  cycleStart: true,
  cycleEnd: true,
  grossSales: true,
  commissionFee: true,
  refundDeductions: true,
  payoutAmount: true,
  status: { select: { code: true } },
} satisfies Prisma.SettlementSelect;

type Row = Prisma.SettlementGetPayload<{ select: typeof SELECT }>;

const SORT_FIELDS = {
  id: 'id',
  cycle_start: 'cycleStart',
  cycle_end: 'cycleEnd',
};

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

@Injectable()
export class SettlementsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly ledger: LedgerService,
  ) {}

  /** A tenant's settlement statements; a super admin sees all, or one tenant by header. */
  async list(
    user: AuthUser | undefined,
    query: SettlementListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'settlement.manage',
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'desc',
    });
    const where: Prisma.SettlementWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.settlement.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.settlement.count({ where }),
    ]);
    return paginated(rows.map(toSettlement), total, page, limit);
  }

  /**
   * Platform finance drafts a cycle for one tenant (the `tenant_id` cookie) from the
   * ledger: revenue credited by payments, promo given, and refunds reversed
   * within the dates. Cycles of a tenant cannot overlap.
   */
  async generate(
    user: AuthUser | undefined,
    dto: GenerateSettlementDto,
    tenantHeader?: string,
  ) {
    const actor = this.requirePlatform(user);
    const caller = await this.ops.resolveCaller(
      user,
      'settlement.manage',
      tenantHeader,
      true,
    );
    const tenantId = caller.tenantId!;
    // An open cycle could still take entries after it is drafted, and the
    // approval would then no longer match the statement.
    if (!cycleClosed(dto.cycle_end, new Date(), OPERATING_OFFSET_MINUTES)) {
      throw new UnprocessableEntityException(
        'A cycle can only be settled once its last day is over',
      );
    }
    const from = new Date(`${dto.cycle_start}T00:00:00Z`);
    const to = new Date(`${dto.cycle_end}T00:00:00Z`);
    to.setUTCDate(to.getUTCDate() + 1);

    const [draftId, revenueId, promoId, paymentRef, refundRef] =
      await Promise.all([
        this.ops.idOf('SETTLEMENT_STATUS', 'DRAFT'),
        this.ops.idOf('LEDGER_ACCOUNT', 'REVENUE_TICKET', 'account'),
        this.ops.idOf('LEDGER_ACCOUNT', 'EXPENSE_PROMO', 'account'),
        this.ops.idOf('LEDGER_REF_TYPE', 'PAYMENT', 'ref_type'),
        this.ops.idOf('LEDGER_REF_TYPE', 'REFUND', 'ref_type'),
      ]);
    const commissionPercent = await this.ops.numberSetting(
      tenantId,
      'PLATFORM_COMMISSION_PERCENT',
      DEFAULT_COMMISSION_PERCENT,
    );

    const created = await this.db.$transaction(async (tx) => {
      await this.ops.lock(tx, `settlement-gen:${tenantId}`);
      const existing = await tx.settlement.findMany({
        where: { tenantId, status: { code: { not: 'CANCELLED' } } },
        select: { cycleStart: true, cycleEnd: true },
      });
      const clash = existing.find(
        (s) =>
          s.cycleStart &&
          s.cycleEnd &&
          cyclesOverlap(
            { start: dto.cycle_start, end: dto.cycle_end },
            { start: day(s.cycleStart)!, end: day(s.cycleEnd)! },
          ),
      );
      if (clash) {
        throw new ConflictException(
          `Cycle overlaps settlement ${day(clash.cycleStart)} to ${day(clash.cycleEnd)}`,
        );
      }

      const sums = await tx.ledgerEntry.groupBy({
        by: ['accountId', 'refTypeId', 'currencyId'],
        where: {
          tenantId,
          postedAt: { gte: from, lt: to },
          OR: [
            {
              accountId: revenueId,
              refTypeId: { in: [paymentRef, refundRef] },
            },
            { accountId: promoId, refTypeId: paymentRef },
          ],
        },
        _sum: { debitAmount: true, creditAmount: true },
      });
      const currencies = new Set(sums.map((s) => s.currencyId));
      if (sums.length === 0) {
        throw new UnprocessableEntityException(
          'No sales or refunds in this cycle',
        );
      }
      if (currencies.size > 1) {
        throw new UnprocessableEntityException(
          'The cycle has more than one currency; settle each separately',
        );
      }
      const pick = (
        account: bigint,
        ref: bigint,
        side: 'debitAmount' | 'creditAmount',
      ) =>
        Number(
          sums.find((s) => s.accountId === account && s.refTypeId === ref)
            ?._sum[side] ?? 0n,
        );
      const amounts = settlementAmounts(
        {
          revenue: pick(revenueId, paymentRef, 'creditAmount'),
          promo: pick(promoId, paymentRef, 'debitAmount'),
          refunds: pick(revenueId, refundRef, 'debitAmount'),
        },
        commissionPercent,
      );
      const problem = settlementProblem(amounts);
      if (problem) {
        throw new UnprocessableEntityException(problem);
      }
      const row = await tx.settlement.create({
        data: {
          tenantId,
          cycleStart: from,
          cycleEnd: new Date(`${dto.cycle_end}T00:00:00Z`),
          grossSales: BigInt(amounts.gross_sales),
          commissionFee: BigInt(amounts.commission_fee),
          refundDeductions: BigInt(amounts.refund_deductions),
          payoutAmount: BigInt(amounts.payout_amount),
          statusId: draftId,
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'CREATE',
        entity: 'SETTLEMENT',
        entityId: row.id,
        diff: { after: toSettlement(row) } as Prisma.InputJsonValue,
      });
      return row;
    });
    return toSettlement(created);
  }

  /**
   * Platform finance approves a DRAFT settlement (the checker; tenants only
   * see statements). The cycle's revenue is cleared into the tenant payable,
   * the platform commission and the promo expense.
   */
  async approve(user: AuthUser | undefined, id: number) {
    const actor = this.requirePlatform(user);
    await this.access.assertPermission(user, 'settlement.manage');
    const settlementId = BigInt(id);
    const [draftId, approvedId, paymentRef, refundRef, revenueId, promoId] =
      await Promise.all([
        this.ops.idOf('SETTLEMENT_STATUS', 'DRAFT'),
        this.ops.idOf('SETTLEMENT_STATUS', 'APPROVED'),
        this.ops.idOf('LEDGER_REF_TYPE', 'PAYMENT', 'ref_type'),
        this.ops.idOf('LEDGER_REF_TYPE', 'REFUND', 'ref_type'),
        this.ops.idOf('LEDGER_ACCOUNT', 'REVENUE_TICKET', 'account'),
        this.ops.idOf('LEDGER_ACCOUNT', 'EXPENSE_PROMO', 'account'),
      ]);

    const saved = await this.db.$transaction(async (tx) => {
      await this.ops.lock(tx, `settlement:${settlementId}`);
      const current = await tx.settlement.findUnique({
        where: { id: settlementId },
        select: { ...SELECT, statusId: true },
      });
      if (!current) {
        throw new NotFoundException(`Settlement ${id} not found`);
      }
      if (current.statusId !== draftId) {
        throw new ConflictException(
          `Settlement is ${current.status.code}; only a DRAFT can be approved`,
        );
      }
      if (!current.cycleStart || !current.cycleEnd) {
        throw new UnprocessableEntityException('Settlement has no cycle dates');
      }
      const from = current.cycleStart;
      const to = new Date(current.cycleEnd);
      to.setUTCDate(to.getUTCDate() + 1);

      const sums = await tx.ledgerEntry.groupBy({
        by: ['accountId', 'refTypeId', 'currencyId'],
        where: {
          tenantId: current.tenantId,
          postedAt: { gte: from, lt: to },
          OR: [
            {
              accountId: revenueId,
              refTypeId: { in: [paymentRef, refundRef] },
            },
            { accountId: promoId, refTypeId: paymentRef },
          ],
        },
        _sum: { debitAmount: true, creditAmount: true },
      });
      const currencies = [...new Set(sums.map((s) => s.currencyId))];
      if (currencies.length !== 1) {
        throw new UnprocessableEntityException(
          'The cycle must have exactly one currency to be approved',
        );
      }
      const pick = (
        account: bigint,
        ref: bigint,
        side: 'debitAmount' | 'creditAmount',
      ) =>
        Number(
          sums.find((s) => s.accountId === account && s.refTypeId === ref)
            ?._sum[side] ?? 0n,
        );
      const revenue = pick(revenueId, paymentRef, 'creditAmount');
      const refunds = pick(revenueId, refundRef, 'debitAmount');
      const promo = pick(promoId, paymentRef, 'debitAmount');
      // The statement must still describe the ledger, or the entry below
      // would not balance against the stored commission and payout.
      if (
        revenue - promo !== Number(current.grossSales) ||
        refunds !== Number(current.refundDeductions)
      ) {
        throw new ConflictException(
          'The ledger for this cycle changed after the settlement was drafted; it must be drafted again',
        );
      }
      await this.ledger.post(tx, {
        tenantId: current.tenantId,
        currencyId: currencies[0]!,
        refType: 'SETTLEMENT',
        refId: current.id,
        lines: settlementLedger({
          revenue,
          refunds,
          promo,
          commission: Number(current.commissionFee),
          payout: Number(current.payoutAmount),
        }),
      });
      const row = await tx.settlement.update({
        where: { id: settlementId },
        data: { statusId: approvedId },
        select: SELECT,
      });
      await this.ops.writeOutbox(tx, {
        tenantId: current.tenantId,
        eventCode: 'SETTLEMENT_APPROVED',
        topicCode: 'SETTLEMENT',
        payload: {
          settlement_id: id,
          payout_amount: Number(current.payoutAmount),
        },
      });
      await this.access.audit(tx, {
        tenantId: current.tenantId,
        actorId: actor.id,
        action: 'APPROVE',
        entity: 'SETTLEMENT',
        entityId: settlementId,
        diff: { status: { from: 'DRAFT', to: 'APPROVED' } },
      });
      return row;
    });
    return toSettlement(saved);
  }

  private requirePlatform(user: AuthUser | undefined): AuthUser {
    const u = this.access.requireUser(user);
    if (!u.isSuperAdmin) {
      throw new ForbiddenException('Only platform finance can do this');
    }
    return u;
  }
}

function toSettlement(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    cycle_start: day(r.cycleStart),
    cycle_end: day(r.cycleEnd),
    gross_sales: Number(r.grossSales),
    commission_fee: Number(r.commissionFee),
    refund_deductions: Number(r.refundDeductions),
    payout_amount: Number(r.payoutAmount),
    status: r.status.code,
  };
}
