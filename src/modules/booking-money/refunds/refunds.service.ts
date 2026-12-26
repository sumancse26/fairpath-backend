import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import { assetAccount } from '../common/ledger.js';
import { LedgerService } from '../common/ledger.service.js';
import type { RefundListQuery } from '../dto/booking.dto.js';
import { RefundSender } from './refund-sender.service.js';

/** bKash refuses a repeat refund within 10 minutes. */
const RESEND_AFTER_MS = 11 * 60_000;

const METHODS_SETTLED_HERE = new Set(['IN_APP_WALLET', 'COUNTER_CASH']);

const SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  paymentId: true,
  approvedBy: true,
  amount: true,
  reason: true,
  sentAt: true,
  status: { select: { code: true } },
  booking: { select: { customerProfileId: true } },
  payment: {
    select: {
      currencyId: true,
      paymentMethod: { select: { code: true } },
      gatewayProvider: { select: { code: true } },
    },
  },
} satisfies Prisma.RefundSelect;

type Row = Prisma.RefundGetPayload<{ select: typeof SELECT }>;

/** The staff side of refunds: what still needs a person (`refund.approve`). */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly access: RegistryAccessService,
    private readonly ledger: LedgerService,
    private readonly sender: RefundSender,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: RefundListQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.caller(user, tenantHeader);
    const { page, limit } = query;
    const { field, dir } = parseSort(
      query.sort,
      { id: 'id', amount: 'amount' },
      { field: 'id', dir: 'desc' },
    );
    const where: Prisma.RefundWhereInput = {
      ...(caller.tenantId !== undefined && { tenantId: caller.tenantId }),
      ...(query.status_id !== undefined && {
        statusId: BigInt(query.status_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.refund.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.refund.count({ where }),
    ]);
    return paginated(rows.map(toRefund), total, page, limit);
  }

  /**
   * Approves the refund of money that arrived too late to be used. It was
   * booked as a prepayment, so it leaves that liability, never revenue.
   */
  async approve(user: AuthUser | undefined, id: number, tenantHeader?: string) {
    const caller = await this.caller(user, tenantHeader);
    const found = await this.find(id, caller.tenantId);
    const method = found.payment.paymentMethod.code;
    const viaGateway = !METHODS_SETTLED_HERE.has(method);
    const [statusId, refundedId] = await Promise.all([
      this.ops.idOf('REFUND_STATUS', viaGateway ? 'REQUESTED' : 'PROCESSED'),
      this.ops.idOf('PAYMENT_STATUS', 'REFUNDED'),
    ]);

    await this.db.$transaction(async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: { id: found.id, status: { code: 'PENDING_APPROVAL' } },
        data: { statusId, approvedBy: caller.staffId },
      });
      if (count === 0) {
        throw new ConflictException('The refund is not awaiting approval');
      }
      const amount = Number(found.amount);
      await this.ledger.post(tx, {
        tenantId: found.tenantId,
        currencyId: found.payment.currencyId,
        refType: 'REFUND',
        refId: found.id,
        lines: [
          { account: 'LIABILITY_CUSTOMER_WALLET', debit: amount, credit: 0 },
          { account: assetAccount(method), debit: 0, credit: amount },
        ],
      });
      await tx.payment.update({
        where: { id: found.paymentId },
        data: { statusId: refundedId },
      });
      if (method === 'IN_APP_WALLET') {
        await this.creditWallet(tx, found);
      }
      if (!viaGateway) {
        await this.ops.writeOutbox(tx, {
          tenantId: found.tenantId,
          eventCode: 'REFUND_PROCESSED',
          topicCode: 'REFUND',
          payload: {
            booking_id: Number(found.bookingId),
            refund_id: id,
            amount,
          },
        });
      }
      await this.audit(tx, found, caller.staffId, 'APPROVE');
    });

    if (viaGateway) {
      await this.sendNow(found.id);
    }
    return toRefund(await this.find(id, caller.tenantId));
  }

  async reject(
    user: AuthUser | undefined,
    id: number,
    reason: string,
    tenantHeader?: string,
  ) {
    const caller = await this.caller(user, tenantHeader);
    const found = await this.find(id, caller.tenantId);
    const statusId = await this.ops.idOf('REFUND_STATUS', 'REJECTED');
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: { id: found.id, status: { code: 'PENDING_APPROVAL' } },
        data: {
          statusId,
          approvedBy: caller.staffId,
          reason: `${found.reason ?? ''} | Rejected: ${reason}`,
        },
      });
      if (count === 0) {
        throw new ConflictException('The refund is not awaiting approval');
      }
      await this.audit(tx, found, caller.staffId, 'REJECT', { reason });
    });
    return toRefund(await this.find(id, caller.tenantId));
  }

  /**
   * Sends again a refund the provider refused, or one whose result was lost
   * and which the provider says it does not have.
   */
  async retry(user: AuthUser | undefined, id: number, tenantHeader?: string) {
    const caller = await this.caller(user, tenantHeader);
    const found = await this.find(id, caller.tenantId);
    const status = found.status.code;
    if (status !== 'FAILED' && status !== 'REQUESTED') {
      throw new ConflictException(`A ${status} refund cannot be sent again`);
    }
    // Even a refusal may have come after the money moved, so always ask first.
    if (found.sentAt) {
      if (Date.now() - found.sentAt.getTime() < RESEND_AFTER_MS) {
        throw new ConflictException(
          'The refund was sent recently; try again later',
        );
      }
      const state = await this.sender.check(found.id);
      if (state === 'PROCESSED') {
        return toRefund(await this.find(id, caller.tenantId));
      }
      // SSLCommerz gives no reference for a refused refund, so none to check.
      const refusedUncheckable =
        status === 'FAILED' &&
        found.payment.gatewayProvider.code === 'SSLCOMMERZ';
      if (state === 'UNKNOWN' && !refusedUncheckable) {
        throw new ConflictException(
          'The provider cannot confirm this refund was not made. Check its merchant panel, make the refund there if it is missing, then mark it complete',
        );
      }
    }
    const statusId = await this.ops.idOf('REFUND_STATUS', 'REQUESTED');
    await this.db.$transaction(async (tx) => {
      // Conditional on what was just read, so two retries send once.
      const { count } = await tx.refund.updateMany({
        where: {
          id: found.id,
          sentAt: found.sentAt,
          status: { code: status },
        },
        data: { statusId, sentAt: null },
      });
      if (count === 0) {
        throw new ConflictException('The refund changed; reload it');
      }
      await this.audit(tx, found, caller.staffId, 'UPDATE', { retry: true });
    });
    await this.sendNow(found.id);
    return toRefund(await this.find(id, caller.tenantId));
  }

  /** Records a refund a person confirmed in the provider's merchant panel. */
  async complete(
    user: AuthUser | undefined,
    id: number,
    note: string,
    tenantHeader?: string,
  ) {
    const caller = await this.caller(user, tenantHeader);
    const found = await this.find(id, caller.tenantId);
    if (!['REQUESTED', 'FAILED'].includes(found.status.code)) {
      throw new ConflictException(
        `A ${found.status.code} refund cannot be marked complete`,
      );
    }
    await this.db.$transaction((tx) =>
      this.audit(tx, found, caller.staffId, 'UPDATE', { completed: note }),
    );
    await this.sender.finish(found, 'PROCESSED', null);
    return toRefund(await this.find(id, caller.tenantId));
  }

  /** The decision is already saved: if sending fails now, the job sends it. */
  private async sendNow(refundId: bigint): Promise<void> {
    await this.sender
      .send(refundId)
      .catch((error: unknown) =>
        this.logger.warn(`Refund ${refundId} not sent yet: ${String(error)}`),
      );
  }

  private async caller(user: AuthUser | undefined, tenantHeader?: string) {
    const caller = await this.ops.resolveCaller(
      user,
      'refund.approve',
      tenantHeader,
      false,
    );
    if (caller.kind !== 'staff') {
      throw new UnprocessableEntityException('Refunds are handled by staff');
    }
    return caller;
  }

  private async find(id: number, tenantId: bigint | undefined): Promise<Row> {
    const row = await this.db.refund.findFirst({
      where: {
        id: BigInt(id),
        ...(tenantId !== undefined && { tenantId }),
      },
      select: SELECT,
    });
    if (!row) {
      throw new NotFoundException(`Refund ${id} not found`);
    }
    return row;
  }

  private async creditWallet(tx: Prisma.TransactionClient, row: Row) {
    const profileId = row.booking.customerProfileId;
    if (profileId === null) {
      throw new UnprocessableEntityException('The wallet owner is unknown');
    }
    const { count } = await tx.walletAccount.updateMany({
      where: { tenantId: row.tenantId, profileId },
      data: { balance: { increment: row.amount } },
    });
    if (count === 0) {
      await tx.walletAccount.create({
        data: { tenantId: row.tenantId, profileId, balance: row.amount },
      });
    }
  }

  private audit(
    tx: Prisma.TransactionClient,
    row: Row,
    staffId: bigint,
    action: 'APPROVE' | 'REJECT' | 'UPDATE',
    diff: Prisma.InputJsonObject = {},
  ) {
    return this.access.audit(tx, {
      tenantId: row.tenantId,
      actorId: staffId.toString(),
      action,
      entity: 'REFUND',
      entityId: row.id,
      diff,
    });
  }
}

function toRefund(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    booking_id: Number(r.bookingId),
    payment_id: Number(r.paymentId),
    payment_method: r.payment.paymentMethod.code,
    approved_by: r.approvedBy === null ? null : Number(r.approvedBy),
    amount: Number(r.amount),
    reason: r.reason,
    status: r.status.code,
    sent_at: r.sentAt?.toISOString() ?? null,
  };
}
