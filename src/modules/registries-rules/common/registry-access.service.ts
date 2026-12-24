import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { hasPermission } from '../../tenancy-access/feature-access/effective-access.js';

type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'CANCEL'
  | 'ALLOCATE'
  | 'PUBLISH'
  | 'APPROVE'
  | 'REJECT'
  | 'REFUND';

/** Permission checks and audit writes shared by the Cluster C features. */
@Injectable()
export class RegistryAccessService {
  constructor(private readonly db: DatabaseService) {}

  /** Any authenticated staff user; returns the user. */
  requireUser(user: AuthUser | undefined): AuthUser {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    return user;
  }

  /** Super admins pass; others need `permission` on their role. */
  async assertPermission(
    user: AuthUser | undefined,
    permission: string,
  ): Promise<AuthUser> {
    const u = this.requireUser(user);
    if (u.isSuperAdmin) {
      return u;
    }
    const granted = await hasPermission(
      this.db,
      { userId: u.id, roleId: u.roleId, tenantId: u.tenantId },
      permission,
    );
    if (!granted) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
    return u;
  }

  /** Appends to the audit trail inside the caller's transaction. */
  async audit(
    tx: Prisma.TransactionClient,
    entry: {
      tenantId: bigint | null;
      actorId: string | number;
      action: AuditAction;
      entity: string;
      entityId: bigint;
      diff?: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    const code = async (group: string, value: string) => {
      const row = await tx.lookupDtl.findFirstOrThrow({
        where: { code: value, productTypeId: null, lookupMst: { code: group } },
        select: { id: true },
      });
      return row.id;
    };
    const [actorTypeId, actionId, entityTypeId] = await Promise.all([
      code('ACTOR_TYPE', 'STAFF'),
      code('AUDIT_ACTION', entry.action),
      code('ENTITY_TYPE', entry.entity),
    ]);
    await tx.auditLog.create({
      data: {
        tenantId: entry.tenantId,
        actorTypeId,
        actorId: BigInt(entry.actorId),
        actionId,
        entityTypeId,
        entityId: entry.entityId,
        diff: entry.diff ?? Prisma.JsonNull,
      },
    });
  }
}
