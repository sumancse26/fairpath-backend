import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import {
  CustomerAuthService,
  readOtpTtlSeconds,
} from './customer-auth.service.js';
import {
  CustomerTokenService,
  customerSigningKey,
} from './customer-token.service.js';
import { InMemoryOtpStore } from '../otp/otp.store.js';
import { sendOtpSchema, verifyOtpSchema } from '../dto/otp.dto.js';

const email = 'rahim.ahmed@example.com';
const now = new Date('2026-12-02T10:00:00Z');
const hints = { apiKey: 'pk_live_1' };
const ACTIVE_TENANT = {
  id: 1n,
  name: 'Greenline Paribahan',
  status: 'ACTIVE' as const,
};

function build() {
  const sender = { send: vi.fn().mockResolvedValue(undefined) };
  const config = {
    get: vi.fn().mockReturnValue(undefined),
    getOrThrow: vi.fn().mockReturnValue('x'.repeat(32)),
  };
  const identity = {
    id: 12345n,
    email,
    phone: null,
    fullName: 'rahim.ahmed',
    createdAt: now,
  };
  const profile = {
    id: 9876n,
    tenantId: 1n,
    identityId: 12345n,
    displayName: email,
    consentMarketing: false,
    consentDataShare: false,
    createdAt: now,
    updatedAt: now,
  };
  const db = {
    customerIdentity: {
      // A new customer by default: no identity yet.
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(identity),
    },
    customerProfile: {
      upsert: vi.fn().mockResolvedValue(profile),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    customerSession: { create: vi.fn().mockResolvedValue({}) },
  };
  const tenants = { resolve: vi.fn().mockResolvedValue(ACTIVE_TENANT) };
  const store = new InMemoryOtpStore();
  const service = new CustomerAuthService(
    store,
    sender as any,
    config as any,
    db as any,
    new CustomerTokenService(config as any),
    tenants as any,
  );
  return { service, sender, db, tenants, store, identity };
}

const sentCode = (sender: { send: ReturnType<typeof vi.fn> }) =>
  sender.send.mock.calls.at(-1)![1] as string;

describe('CustomerAuthService.sendOtp', () => {
  let ctx: ReturnType<typeof build>;
  beforeEach(() => {
    ctx = build();
  });

  it('sends a 6-digit code by SMS and never returns it', async () => {
    const result = await ctx.service.sendOtp({ email }, hints);

    expect(result).toEqual({
      message: 'OTP sent successfully',
      expires_in: 300,
    });
    expect(ctx.sender.send).toHaveBeenCalledOnce();
    expect(ctx.sender.send.mock.calls[0][0]).toBe(email);
    expect(sentCode(ctx.sender)).toMatch(/^\d{6}$/);
  });

  it('rejects the 4th request for an email inside the window with 429', async () => {
    for (let i = 0; i < 3; i++) await ctx.service.sendOtp({ email }, hints);

    const err = await ctx.service.sendOtp({ email }, hints).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(ctx.sender.send).toHaveBeenCalledTimes(3);
  });

  it('limits each email independently', async () => {
    for (let i = 0; i < 3; i++) await ctx.service.sendOtp({ email }, hints);
    await expect(
      ctx.service.sendOtp({ email: 'other@example.com' }, hints),
    ).resolves.toBeDefined();
  });
});

describe('CustomerAuthService.verifyOtp', () => {
  let ctx: ReturnType<typeof build>;
  beforeEach(() => {
    ctx = build();
  });

  it('signs in with the right code and returns token, identity and profile', async () => {
    await ctx.service.sendOtp({ email }, hints);
    const result = await ctx.service.verifyOtp(
      { email, otp: sentCode(ctx.sender) },
      hints,
    );

    expect(ctx.tenants.resolve).toHaveBeenCalledWith(hints);
    expect(result.token.split('.')).toHaveLength(3);
    expect(result.identity).toMatchObject({ id: 12345, email });
    expect(result.profile).toMatchObject({
      id: 9876,
      tenant_id: 1,
      identity_id: 12345,
      consent_marketing: false,
    });
    const session = ctx.db.customerSession.create.mock.calls[0][0].data;
    expect(session.tenantId).toBe(1n);
    expect(session.tokenHash).toBe(CustomerTokenService.hash(result.token));
    expect(session.tokenHash).not.toBe(result.token);
  });

  it('uses a code only once', async () => {
    await ctx.service.sendOtp({ email }, hints);
    const otp = sentCode(ctx.sender);
    await ctx.service.verifyOtp({ email, otp }, hints);

    await expect(ctx.service.verifyOtp({ email, otp }, hints)).rejects.toThrow(
      'Invalid or expired OTP',
    );
  });

  it('rejects a wrong code, then voids the code after 3 wrong guesses', async () => {
    await ctx.service.sendOtp({ email }, hints);
    const good = sentCode(ctx.sender);
    const bad = good === '000000' ? '000001' : '000000';

    await expect(
      ctx.service.verifyOtp({ email, otp: bad }, hints),
    ).rejects.toThrow('Invalid or expired OTP');
    await expect(
      ctx.service.verifyOtp({ email, otp: bad }, hints),
    ).rejects.toThrow('Invalid or expired OTP');
    const err = await ctx.service
      .verifyOtp({ email, otp: bad }, hints)
      .catch((e) => e);
    expect(err.getStatus()).toBe(429);

    // Even the right code no longer works.
    await expect(
      ctx.service.verifyOtp({ email, otp: good }, hints),
    ).rejects.toThrow('Invalid or expired OTP');
    expect(ctx.db.customerSession.create).not.toHaveBeenCalled();
  });

  it('rejects when no code was requested', async () => {
    await expect(
      ctx.service.verifyOtp({ email, otp: '123456' }, hints),
    ).rejects.toThrow('Invalid or expired OTP');
  });

  it('does not touch the OTP when the tenant cannot be resolved', async () => {
    await ctx.service.sendOtp({ email }, hints);
    const otp = sentCode(ctx.sender);
    ctx.tenants.resolve.mockRejectedValueOnce(new Error('no tenant'));

    await expect(ctx.service.verifyOtp({ email, otp }, {})).rejects.toThrow(
      'no tenant',
    );
    await expect(
      ctx.service.verifyOtp({ email, otp }, hints),
    ).resolves.toBeDefined();
  });

  it('reuses an existing identity stored with different casing', async () => {
    ctx.db.customerIdentity.findFirst.mockResolvedValueOnce({
      ...ctx.identity,
      email: 'Rahim.Ahmed@Example.com',
    });
    await ctx.service.sendOtp({ email }, hints);
    await ctx.service.verifyOtp({ email, otp: sentCode(ctx.sender) }, hints);

    expect(ctx.db.customerIdentity.findFirst.mock.calls[0][0].where).toEqual({
      email: { equals: email, mode: 'insensitive' },
    });
    expect(ctx.db.customerIdentity.create).not.toHaveBeenCalled();
  });

  it('reads back the identity when a concurrent request created it first', async () => {
    ctx.db.customerIdentity.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );
    ctx.db.customerIdentity.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(ctx.identity);
    await ctx.service.sendOtp({ email }, hints);

    const res = await ctx.service.verifyOtp(
      { email, otp: sentCode(ctx.sender) },
      hints,
    );
    expect(res.identity.id).toBe(12345);
  });
});

describe('CustomerAuthService corner cases', () => {
  it('answers 503 and voids the code when the email cannot be sent', async () => {
    const ctx = build();
    ctx.sender.send.mockRejectedValueOnce(new Error('SMTP down'));

    const err = await ctx.service.sendOtp({ email }, hints).catch((e) => e);
    expect(err.getStatus()).toBe(503);

    const code = sentCode(ctx.sender);
    await expect(
      ctx.service.verifyOtp({ email, otp: code }, { apiKey: 'pk' }),
    ).rejects.toThrow('Invalid or expired OTP');
  });

  it.each([
    [undefined, 300],
    ['', 300],
    ['600', 600],
    ['0', 60],
    ['-5', 60],
    ['999999', 3600],
  ])('OTP_TTL_SECONDS=%s gives %s seconds', (raw, expected) => {
    expect(readOtpTtlSeconds(raw)).toBe(expected);
  });

  it('refuses a non-numeric OTP_TTL_SECONDS at startup', () => {
    expect(() => readOtpTtlSeconds('5m')).toThrow(/whole number/);
  });
});

describe('InMemoryOtpStore', () => {
  const opts = { ttlMs: 60_000, maxSends: 3, windowMs: 300_000 };

  it('stops accepting new recipients when full, but serves existing ones', () => {
    const store = new InMemoryOtpStore(2);
    expect(store.issue('a', { ...opts, codeHash: 'h1', now: 0 }).ok).toBe(true);
    expect(store.issue('b', { ...opts, codeHash: 'h2', now: 0 }).ok).toBe(true);
    expect(store.issue('c', { ...opts, codeHash: 'h3', now: 0 }).ok).toBe(
      false,
    );
    expect(store.issue('a', { ...opts, codeHash: 'h4', now: 1 }).ok).toBe(true);
    // Once the window has passed, old entries are purged and room frees up.
    expect(store.issue('c', { ...opts, codeHash: 'h5', now: 400_000 }).ok).toBe(
      true,
    );
  });

  it('treats a hash of a different length as a wrong guess, not a crash', () => {
    const store = new InMemoryOtpStore();
    store.issue('a', { ...opts, codeHash: 'abcd', now: 0 });
    expect(store.verify('a', { codeHash: 'abc', maxAttempts: 3, now: 1 })).toBe(
      'invalid',
    );
  });
});

describe('otp schemas', () => {
  it('accepts an email and normalises its case and spacing', () => {
    expect(
      sendOtpSchema.parse({ email: '  Rahim.Ahmed@Example.COM ' }),
    ).toEqual({
      email: 'rahim.ahmed@example.com',
    });
  });

  it.each(['01712345678', 'rahim@', '@example.com', 'a b@example.com', ''])(
    'rejects email %s',
    (value) => {
      expect(sendOtpSchema.safeParse({ email: value }).success).toBe(false);
    },
  );

  it.each(['491823', ' 000000 '])('accepts otp %s', (otp) => {
    expect(verifyOtpSchema.safeParse({ email, otp }).success).toBe(true);
  });

  it.each(['12345', '1234567', 'abcdef', ''])('rejects otp %s', (otp) => {
    expect(verifyOtpSchema.safeParse({ email, otp }).success).toBe(false);
  });
});

describe('customer-auth mismatches', () => {
  it('sends the email in the operator name (white-label)', async () => {
    const ctx = build();
    await ctx.service.sendOtp({ email }, hints);
    expect(ctx.sender.send).toHaveBeenCalledWith(
      email,
      expect.stringMatching(/^\d{6}$/),
      300,
      'Greenline Paribahan',
    );
  });

  it('does not send anything when the tenant cannot be resolved', async () => {
    const ctx = build();
    ctx.tenants.resolve.mockRejectedValueOnce(new Error('no tenant'));
    await expect(ctx.service.sendOtp({ email }, {})).rejects.toThrow(
      'no tenant',
    );
    expect(ctx.sender.send).not.toHaveBeenCalled();
  });

  it('a code requested on one tenant does not work on another', async () => {
    const ctx = build();
    await ctx.service.sendOtp({ email }, hints);
    const otp = sentCode(ctx.sender);

    ctx.tenants.resolve.mockResolvedValueOnce({
      id: 2n,
      name: 'Other Operator',
      status: 'ACTIVE',
    });
    await expect(
      ctx.service.verifyOtp({ email, otp }, { apiKey: 'pk_other' }),
    ).rejects.toThrow('Invalid or expired OTP');
    expect(ctx.db.customerSession.create).not.toHaveBeenCalled();
  });

  describe('suspended tenant (read-only)', () => {
    const SUSPENDED = {
      id: 1n,
      name: 'Greenline Paribahan',
      status: 'SUSPENDED' as const,
    };

    it('refuses new customers before any email is sent', async () => {
      const ctx = build();
      ctx.tenants.resolve.mockResolvedValue(SUSPENDED);
      const err = await ctx.service.sendOtp({ email }, hints).catch((e) => e);
      expect(err.getStatus()).toBe(403);
      expect(ctx.sender.send).not.toHaveBeenCalled();
    });

    it('lets an existing customer sign in to see their bookings', async () => {
      const ctx = build();
      ctx.tenants.resolve.mockResolvedValue(SUSPENDED);
      ctx.db.customerProfile.findFirst.mockResolvedValue({ id: 9876n });

      await ctx.service.sendOtp({ email }, hints);
      const res = await ctx.service.verifyOtp(
        { email, otp: sentCode(ctx.sender) },
        hints,
      );
      expect(res.token).toBeTruthy();
      expect(ctx.db.customerProfile.findFirst.mock.calls[0][0].where).toEqual({
        tenantId: 1n,
        identity: { email: { equals: email, mode: 'insensitive' } },
      });
    });
  });

  it('treats a blank OTP_TTL_SECONDS as unset', () => {
    expect(readOtpTtlSeconds('   ')).toBe(300);
  });
});

describe('customer signing key', () => {
  const cfg = (values: Record<string, string>) =>
    ({
      get: (k: string) => values[k],
      getOrThrow: (k: string) => values[k],
    }) as any;

  it('refuses a customer key equal to the staff key', () => {
    const same = 'k'.repeat(40);
    expect(() =>
      customerSigningKey(
        cfg({ JWT_SECRET: same, CUSTOMER_JWT_SECRET: ` ${same} ` }),
      ),
    ).toThrow(/must differ/);
  });

  it('derives a different key when none is set', () => {
    const staff = 'k'.repeat(40);
    const key = customerSigningKey(cfg({ JWT_SECRET: staff }));
    expect(key).not.toBe(staff);
    expect(key).toHaveLength(64);
  });
});

describe('CustomerAuthService.switchTenant', () => {
  const customer = { identityId: 12345n, tenantId: 1n, profileId: 9876n };
  const expiresAt = new Date('2026-12-09T10:00:00Z');

  function setup(current: unknown = { id: 7n, expiresAt }) {
    const ctx = build();
    const db = ctx.db as any;
    db.customerSession.findFirst = vi.fn().mockResolvedValue(current);
    db.customerSession.deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    db.customerIdentity.findUnique = vi.fn().mockResolvedValue(ctx.identity);
    db.$transaction = vi.fn().mockResolvedValue([]);
    ctx.tenants.resolve.mockResolvedValue({ ...ACTIVE_TENANT, id: 2n });
    return { ...ctx, db };
  }

  it('replaces the session without extending it', async () => {
    const { service, db } = setup();

    const { token } = await service.switchTenant(customer, 'old', 2);

    expect(db.customerSession.create).toHaveBeenCalledWith({
      data: {
        identityId: 12345n,
        tenantId: 2n,
        tokenHash: CustomerTokenService.hash(token),
        expiresAt,
      },
    });
    expect(db.customerSession.deleteMany).toHaveBeenCalledWith({
      where: { id: 7n },
    });
  });

  it('refuses a token that has no session', async () => {
    const { service, db } = setup(null);

    await expect(service.switchTenant(customer, 'gone', 2)).rejects.toThrow(
      'Please sign in again',
    );
    expect(db.customerSession.create).not.toHaveBeenCalled();
  });
});
