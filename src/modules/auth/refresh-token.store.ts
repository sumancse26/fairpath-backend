import { Injectable, Logger } from '@nestjs/common';
import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { Prisma } from '../../generated/prisma/client.js';
import { DatabaseService } from '../../database/database.service.js';

/** Used when a family has no stored tokens left to read its expiry from. */
const FALLBACK_REVOCATION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Share of saves that also purge expired rows, so the tables stay bounded. */
const CLEANUP_PROBABILITY = 0.02;

/**
 * PostgreSQL-backed refresh tokens, so sessions survive restarts and work
 * across several instances. Rotation, reuse detection and expiry rules are
 * enforced by `TokenService`; this class only persists them.
 */
@Injectable()
export class PrismaRefreshTokenStore implements RefreshTokenStore {
  private readonly logger = new Logger(PrismaRefreshTokenStore.name);

  constructor(
    private readonly db: DatabaseService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const row = await this.db.staffRefreshToken.findUnique({ where: { id } });
    if (!row) {
      return undefined;
    }
    return {
      id: row.id,
      familyId: row.familyId,
      userId: row.staffUserId.toString(),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
      ...(row.usedAt && { usedAt: row.usedAt }),
      ...(row.claims !== null && {
        claims: row.claims as Record<string, unknown>,
      }),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.db.staffRefreshToken.create({
      data: {
        id: record.id,
        familyId: record.familyId,
        staffUserId: BigInt(record.userId),
        claims: record.claims as Prisma.InputJsonValue | undefined,
        usedAt: record.usedAt,
        expiresAt: record.expiresAt,
        familyExpiresAt: record.familyExpiresAt,
        createdAt: record.createdAt,
      },
    });

    if (Math.random() < CLEANUP_PROBABILITY) {
      void this.purgeExpired(record.createdAt);
    }
  }

  /** One conditional write: of concurrent callers exactly one gets `true`. */
  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const { count } = await this.db.staffRefreshToken.updateMany({
      where: { id, usedAt: null },
      data: { usedAt: at },
    });
    return count > 0;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    const latest = await this.db.staffRefreshToken.aggregate({
      where: { familyId },
      _max: { familyExpiresAt: true },
    });
    const expiresAt =
      latest._max.familyExpiresAt ??
      new Date(Date.now() + FALLBACK_REVOCATION_TTL_MS);

    await this.db.refreshTokenFamilyRevocation.upsert({
      where: { familyId },
      create: { familyId, expiresAt },
      update: {},
    });
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const revoked = await this.db.refreshTokenFamilyRevocation.findUnique({
      where: { familyId },
      select: { familyId: true },
    });
    return revoked !== null;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    const families = await this.db.staffRefreshToken.groupBy({
      by: ['familyId'],
      where: { staffUserId: BigInt(userId) },
      _max: { familyExpiresAt: true },
    });
    if (families.length === 0) {
      return;
    }

    await this.db.refreshTokenFamilyRevocation.createMany({
      data: families.map((family) => ({
        familyId: family.familyId,
        expiresAt:
          family._max.familyExpiresAt ??
          new Date(Date.now() + FALLBACK_REVOCATION_TTL_MS),
      })),
      skipDuplicates: true,
    });
  }

  private async purgeExpired(now: Date): Promise<void> {
    try {
      await this.db.$transaction([
        this.db.staffRefreshToken.deleteMany({
          where: { familyExpiresAt: { lt: now } },
        }),
        this.db.refreshTokenFamilyRevocation.deleteMany({
          where: { expiresAt: { lt: now } },
        }),
      ]);
    } catch (error) {
      this.logger.warn(
        `Expired token cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
