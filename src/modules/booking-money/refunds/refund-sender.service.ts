import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import { OperationsAccessService } from '../../operations-allocation/common/operations-access.service.js';
import {
  GatewayRejectedError,
  type RefundOutcome,
  type RefundState,
} from '../common/payment-gateway.js';
import { PaymentGateways } from '../gateways/payment-gateways.js';

export type SentStatus = 'REQUESTED' | 'PROCESSED' | 'FAILED';

const SELECT = {
  id: true,
  tenantId: true,
  bookingId: true,
  paymentId: true,
  amount: true,
  reason: true,
  sentAt: true,
  gatewayRefundRef: true,
  status: { select: { code: true } },
  payment: {
    select: {
      gatewayTxnId: true,
      gatewayRef: true,
      gatewayProvider: { select: { code: true } },
    },
  },
} satisfies Prisma.RefundSelect;

type Row = Prisma.RefundGetPayload<{ select: typeof SELECT }>;

/**
 * Gives `REQUESTED` gateway refunds to their provider. A refund is claimed by
 * stamping `sent_at` first, so it is sent once; after that only the provider's
 * status (or a member of staff) can move it on.
 */
@Injectable()
export class RefundSender {
  private readonly logger = new Logger(RefundSender.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly gateways: PaymentGateways,
  ) {}

  /** Sends a refund nobody has sent yet; otherwise reports where it stands. */
  async send(refundId: bigint): Promise<SentStatus> {
    const row = await this.load(refundId);
    // Throws before the claim when the provider is not configured.
    const gateway = this.gateways.for(row.payment.gatewayProvider.code);
    const { count } = await this.db.refund.updateMany({
      where: { id: refundId, sentAt: null, status: { code: 'REQUESTED' } },
      data: { sentAt: new Date() },
    });
    if (count === 0) {
      return (await this.load(refundId)).status.code as SentStatus;
    }
    let outcome: RefundOutcome;
    try {
      outcome = await gateway.refund(toInput(row));
    } catch (error) {
      const refused = error instanceof GatewayRejectedError;
      this.logger.error(
        `Refund ${refundId} ${refused ? 'was refused' : 'has an unknown result'}: ${String(error)}`,
      );
      if (!refused) {
        return 'REQUESTED';
      }
      await this.finish(row, 'FAILED', null);
      return 'FAILED';
    }
    if (outcome.status === 'PROCESSED') {
      await this.finish(row, 'PROCESSED', outcome.reference);
      return 'PROCESSED';
    }
    if (outcome.reference) {
      await this.db.refund.update({
        where: { id: refundId },
        data: { gatewayRefundRef: outcome.reference },
      });
    }
    return 'REQUESTED';
  }

  /** Asks the provider about a sent refund, and records it if it went through. */
  async check(refundId: bigint): Promise<RefundState['state']> {
    const row = await this.load(refundId);
    const others = await this.db.refund.findMany({
      where: {
        paymentId: row.paymentId,
        id: { not: refundId },
        gatewayRefundRef: { not: null },
      },
      select: { gatewayRefundRef: true },
    });
    const result = await this.gateways
      .for(row.payment.gatewayProvider.code)
      .refundStatus({
        ...toInput(row),
        reference: row.gatewayRefundRef,
        knownReferences: others.map((o) => o.gatewayRefundRef!),
      });
    if (result.state === 'PROCESSED') {
      await this.finish(row, 'PROCESSED', result.reference);
    }
    return result.state;
  }

  /** Moves a refund on from REQUESTED (or FAILED) once, raising the event once. */
  async finish(
    row: Pick<Row, 'id' | 'tenantId' | 'bookingId' | 'amount'>,
    status: 'PROCESSED' | 'FAILED',
    reference: string | null,
  ): Promise<void> {
    const statusId = await this.ops.idOf('REFUND_STATUS', status);
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: {
          id: row.id,
          status: {
            code: {
              in: status === 'FAILED' ? ['REQUESTED'] : ['REQUESTED', 'FAILED'],
            },
          },
        },
        data: {
          statusId,
          ...(reference && { gatewayRefundRef: reference }),
        },
      });
      if (count === 1 && status === 'PROCESSED') {
        await this.ops.writeOutbox(tx, {
          tenantId: row.tenantId,
          eventCode: 'REFUND_PROCESSED',
          topicCode: 'REFUND',
          payload: {
            booking_id: Number(row.bookingId),
            refund_id: Number(row.id),
            amount: Number(row.amount),
          },
        });
      }
    });
  }

  private load(refundId: bigint): Promise<Row> {
    return this.db.refund.findUniqueOrThrow({
      where: { id: refundId },
      select: SELECT,
    });
  }
}

function toInput(row: Row) {
  return {
    gatewayTxnId: row.payment.gatewayTxnId,
    gatewayRef: row.payment.gatewayRef,
    amount: Number(row.amount),
    reason: row.reason ?? 'Booking cancelled',
    refundId: Number(row.id),
  };
}
