import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefreshTokenRecord } from '@nestjs/authentication';
import { PrismaRefreshTokenStore } from './refresh-token.store.js';

type Row = {
  id: string;
  familyId: string;
  staffUserId: bigint;
  claims: unknown;
  usedAt: Date | null;
  expiresAt: Date;
  familyExpiresAt: Date;
  createdAt: Date;
};

/** Minimal in-memory stand-in for the two Prisma models the store uses. */
function createFakeDb() {
  const tokens = new Map<string, Row>();
  const revoked = new Map<string, { familyId: string; expiresAt: Date }>();

  return {
    tokens,
    revoked,
    staffRefreshToken: {
      findUnique: async ({ where }: any) => tokens.get(where.id) ?? null,
      create: async ({ data }: any) => {
        tokens.set(data.id, {
          ...data,
          claims: data.claims ?? null,
          usedAt: data.usedAt ?? null,
        });
      },
      updateMany: async ({ where, data }: any) => {
        const row = tokens.get(where.id);
        if (!row || row.usedAt !== null) return { count: 0 };
        row.usedAt = data.usedAt;
        return { count: 1 };
      },
      aggregate: async ({ where }: any) => {
        const dates = [...tokens.values()]
          .filter((t) => t.familyId === where.familyId)
          .map((t) => t.familyExpiresAt.getTime());
        return {
          _max: {
            familyExpiresAt: dates.length ? new Date(Math.max(...dates)) : null,
          },
        };
      },
      groupBy: async ({ where }: any) => {
        const byFamily = new Map<string, Date>();
        for (const t of tokens.values()) {
          if (t.staffUserId === where.staffUserId) {
            byFamily.set(t.familyId, t.familyExpiresAt);
          }
        }
        return [...byFamily].map(([familyId, familyExpiresAt]) => ({
          familyId,
          _max: { familyExpiresAt },
        }));
      },
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    refreshTokenFamilyRevocation: {
      upsert: async ({ create }: any) => {
        if (!revoked.has(create.familyId)) revoked.set(create.familyId, create);
      },
      findUnique: async ({ where }: any) =>
        revoked.has(where.familyId) ? { familyId: where.familyId } : null,
      createMany: async ({ data }: any) => {
        for (const row of data) {
          if (!revoked.has(row.familyId)) revoked.set(row.familyId, row);
        }
      },
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
}

describe('PrismaRefreshTokenStore', () => {
  let db: ReturnType<typeof createFakeDb>;
  let store: PrismaRefreshTokenStore;
  const registerSource = vi.fn();

  const record = (
    over: Partial<RefreshTokenRecord> = {},
  ): RefreshTokenRecord => ({
    id: 'a'.repeat(64),
    familyId: 'fam-1',
    userId: '10',
    createdAt: new Date('2026-11-29T10:00:00Z'),
    expiresAt: new Date('2026-12-06T10:00:00Z'),
    familyExpiresAt: new Date('2026-12-29T10:00:00Z'),
    ...over,
  });

  beforeEach(() => {
    db = createFakeDb();
    store = new PrismaRefreshTokenStore(db as any, { registerSource } as any);
  });

  it('registers itself as the refresh token source', () => {
    expect(registerSource).toHaveBeenCalledWith({ refreshTokens: store });
  });

  it('round-trips a record and omits optional fields when absent', async () => {
    await store.saveRefreshToken(record({ claims: { amr: ['pwd'] } }));
    const loaded = await store.getRefreshToken('a'.repeat(64));

    expect(loaded).toMatchObject({ userId: '10', claims: { amr: ['pwd'] } });
    expect(loaded).not.toHaveProperty('usedAt');
    expect(await store.getRefreshToken('missing')).toBeUndefined();
  });

  it('lets exactly one caller mark a token as used', async () => {
    await store.saveRefreshToken(record());
    const at = new Date();

    expect(await store.markRefreshTokenUsed('a'.repeat(64), at)).toBe(true);
    expect(await store.markRefreshTokenUsed('a'.repeat(64), at)).toBe(false);
    expect((await store.getRefreshToken('a'.repeat(64)))?.usedAt).toEqual(at);
  });

  it('revokes a family, including tokens saved afterwards', async () => {
    await store.saveRefreshToken(record());
    await store.revokeRefreshTokenFamily('fam-1');
    await store.saveRefreshToken(record({ id: 'b'.repeat(64) }));

    expect(await store.isRefreshTokenFamilyRevoked('fam-1')).toBe(true);
    expect(await store.isRefreshTokenFamilyRevoked('other')).toBe(false);
  });

  it('revokes every family of a user and no one else’s', async () => {
    await store.saveRefreshToken(record());
    await store.saveRefreshToken(
      record({ id: 'c'.repeat(64), familyId: 'fam-2' }),
    );
    await store.saveRefreshToken(
      record({ id: 'd'.repeat(64), familyId: 'fam-3', userId: '99' }),
    );

    await store.revokeUserRefreshTokens('10');

    expect(await store.isRefreshTokenFamilyRevoked('fam-1')).toBe(true);
    expect(await store.isRefreshTokenFamilyRevoked('fam-2')).toBe(true);
    expect(await store.isRefreshTokenFamilyRevoked('fam-3')).toBe(false);
  });
});
