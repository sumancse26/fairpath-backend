import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import type { LedgerLine } from './ledger.js';

/** Writes balanced ledger entries for one business reference. */
@Injectable()
export class LedgerService {
  constructor(private readonly lookups: LookupResolver) {}

  async post(
    tx: Prisma.TransactionClient,
    entry: {
      tenantId: bigint;
      currencyId: bigint;
      /** LEDGER_REF_TYPE code. */
      refType: string;
      refId: bigint;
      lines: LedgerLine[];
    },
  ): Promise<void> {
    if (entry.lines.length === 0) {
      return;
    }
    const [refTypeId, accountIds] = await Promise.all([
      this.lookups.idOf('LEDGER_REF_TYPE', entry.refType, 'ref_type'),
      this.lookups.idsOf(
        'LEDGER_ACCOUNT',
        entry.lines.map((l) => l.account),
        'account',
      ),
    ]);
    const accountOf = new Map(
      [...new Set(entry.lines.map((l) => l.account))].map((code, i) => [
        code,
        accountIds[i]!,
      ]),
    );
    await tx.ledgerEntry.createMany({
      data: entry.lines.map((l) => ({
        tenantId: entry.tenantId,
        accountId: accountOf.get(l.account)!,
        debitAmount: BigInt(l.debit),
        creditAmount: BigInt(l.credit),
        currencyId: entry.currencyId,
        refTypeId,
        refId: entry.refId,
      })),
    });
  }
}
