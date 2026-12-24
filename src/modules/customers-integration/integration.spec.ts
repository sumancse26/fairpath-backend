import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  CustomersService,
  MAX_SAVED_TRAVELERS,
} from './customers/customers.service.js';
import { ApiKeysService } from './api-keys/api-keys.service.js';
import { WebhooksService } from './webhooks/webhooks.service.js';
import { TenantAccessService } from './common/tenant-access.service.js';
import { LookupResolver } from './common/lookup-resolver.service.js';
import {
  createSavedTravelerSchema,
  updateProfileSchema,
} from './dto/customer.dto.js';
import { createApiKeySchema, listQuerySchema } from './dto/api-key.dto.js';
import { createWebhookSchema } from './dto/webhook.dto.js';

const now = new Date('2026-12-02T10:00:00Z');
const customer = { identityId: 12345n, profileId: 9876n, tenantId: 1n };
const staff = (over: Record<string, unknown> = {}) =>
  ({
    id: '55',
    tenantId: '1',
    roleId: '3',
    isSuperAdmin: false,
    ...over,
  }) as any;

/** Lookup rows by group, so the resolver behaves like the seeded table. */
const LOOKUPS: Record<string, Record<string, bigint>> = {
  GENDER: { MALE: 1n, FEMALE: 2n },
  COUNTRY: { BD: 10n },
  TRAVELER_TYPE: { ADULT: 20n },
  API_KEY_TYPE: { SECRET: 30n, AGENT: 31n, PUBLISHABLE: 32n },
  API_SCOPE: { TRIP_READ: 40n, BOOKING_WRITE: 41n },
  EVENT_TYPE: { BOOKING_CONFIRMED: 50n, TRIP_DELAYED: 51n },
};

function lookupDb() {
  return {
    lookupDtl: {
      findMany: vi.fn(async ({ where }: any) => {
        if (where.id) {
          return Object.values(LOOKUPS).flatMap((g) =>
            Object.entries(g)
              .filter(([, id]) => where.id.in.includes(id))
              .map(([code, id]) => ({ id, code })),
          );
        }
        const group = LOOKUPS[where.lookupMst.code] ?? {};
        return where.code.in
          .filter((c: string) => c in group)
          .map((code: string) => ({ id: group[code], code }));
      }),
    },
  };
}

describe('CustomersService', () => {
  let db: any;
  let service: CustomersService;
  const profileRow = {
    id: 9876n,
    tenantId: 1n,
    identityId: 12345n,
    displayName: 'Rahim A.',
    consentMarketing: true,
    consentDataShare: false,
    createdAt: now,
    updatedAt: now,
  };

  beforeEach(() => {
    db = {
      ...lookupDb(),
      customerProfile: {
        findFirst: vi.fn().mockResolvedValue(profileRow),
        update: vi.fn().mockResolvedValue({ ...profileRow, consentDataShare: true }),
      },
      savedTraveler: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({
          id: 4001n,
          tenantId: 1n,
          profileId: 9876n,
          name: 'Fatima Begum',
          dateOfBirth: new Date('1992-05-14T00:00:00Z'),
          gender: { code: 'FEMALE' },
          nationality: { code: 'BD' },
          travelerType: { code: 'ADULT' },
        }),
      },
    };
    service = new CustomersService(db, new LookupResolver(db));
  });

  it('returns the profile with numeric ids', async () => {
    expect(await service.getProfile(customer)).toMatchObject({
      id: 9876,
      tenant_id: 1,
      identity_id: 12345,
      display_name: 'Rahim A.',
    });
    expect(db.customerProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 9876n, tenantId: 1n },
    });
  });

  it('updates only the fields that were sent', async () => {
    await service.updateProfile(customer, { consent_data_share: true });
    expect(db.customerProfile.update).toHaveBeenCalledWith({
      where: { id: 9876n },
      data: { consentDataShare: true },
    });
  });

  it('lists saved travelers of this profile and tenant only', async () => {
    const res = await service.listSavedTravelers(customer, {
      page: 2,
      limit: 5,
    });
    const where = { profileId: 9876n, tenantId: 1n };
    expect(db.savedTraveler.count).toHaveBeenCalledWith({ where });
    expect(db.savedTraveler.findMany.mock.calls[0][0]).toMatchObject({
      where,
      skip: 5,
      take: 5,
    });
    expect(res.meta).toEqual({ total: 1, page: 2, limit: 5, pages: 1 });
  });

  it('saves a traveler, resolving lookup codes, and ignores body ids', async () => {
    const res = await service.createSavedTraveler(customer, {
      name: 'Fatima Begum',
      gender: 'FEMALE',
      nationality: 'BD',
      traveler_type: 'ADULT',
      date_of_birth: '1992-05-14',
    });
    expect(db.savedTraveler.create.mock.calls[0][0].data).toMatchObject({
      tenantId: 1n,
      profileId: 9876n,
      genderId: 2n,
      nationalityId: 10n,
      travelerTypeId: 20n,
    });
    expect(res).toMatchObject({
      id: 4001,
      gender: 'FEMALE',
      date_of_birth: '1992-05-14',
      nationality: 'BD',
    });
  });

  it('rejects an unknown nationality code with 400', async () => {
    await expect(
      service.createSavedTraveler(customer, {
        name: 'Someone',
        gender: 'MALE',
        nationality: 'ZZ',
        traveler_type: 'ADULT',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('TenantAccessService', () => {
  const build = (granted: boolean) => {
    const db: any = {
      rolePermission: {
        findFirst: vi.fn().mockResolvedValue(granted ? { roleId: 3n } : null),
      },
      features: { findFirst: vi.fn().mockResolvedValue(null) },
      tenantRoleFeatures: { findFirst: vi.fn().mockResolvedValue(null) },
      tenant: { findUnique: vi.fn().mockResolvedValue({ id: 7n }) },
    };
    return { db, access: new TenantAccessService(db) };
  };

  it('pins tenant users to their own tenant when they hold the permission', async () => {
    const { access, db } = build(true);
    expect(await access.resolve(staff(), 'apikey.manage', undefined, true)).toBe(1n);
    expect(db.rolePermission.findFirst).toHaveBeenCalledWith({
      where: { roleId: 3n, permission: { code: 'apikey.manage' } },
      select: { roleId: true },
    });
  });

  it('refuses a user without the permission', async () => {
    const { access } = build(false);
    await expect(
      access.resolve(staff(), 'apikey.manage', undefined, true),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses X-Tenant-ID for another tenant', async () => {
    const { access } = build(true);
    await expect(
      access.resolve(staff(), 'apikey.manage', '2', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a super admin pick the tenant, and requires it for writes', async () => {
    const { access } = build(false);
    const admin = staff({ isSuperAdmin: true, tenantId: null });
    expect(await access.resolve(admin, 'apikey.manage', '7', true)).toBe(7n);
    expect(await access.resolve(admin, 'apikey.manage', undefined, false)).toBeUndefined();
    await expect(
      access.resolve(admin, 'apikey.manage', undefined, true),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ApiKeysService', () => {
  let db: any;
  let service: ApiKeysService;
  const row = {
    id: 88n,
    tenantId: 1n,
    agentId: null,
    publicKey: 'pk_live_x',
    allowedOrigins: ['https://greenline.com.bd'],
    scopeIds: [40n, 41n],
    isActive: true,
    createdAt: now,
    keyType: { code: 'SECRET' },
  };

  beforeEach(() => {
    db = {
      ...lookupDb(),
      agent: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ id: 101n, status: { code: 'ACTIVE' } }),
      },
      apiKey: {
        create: vi.fn().mockResolvedValue(row),
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([row]),
      },
    };
    const access = { resolve: vi.fn().mockResolvedValue(1n) };
    service = new ApiKeysService(db, access as any, new LookupResolver(db));
  });

  it('generates a key pair, stores only the secret hash and reveals the secret once', async () => {
    const res = await service.create(staff(), {
      key_type: 'SECRET',
      allowed_origins: ['https://greenline.com.bd'],
      scopes: ['TRIP_READ', 'BOOKING_WRITE'],
      is_active: true,
    });

    const data = db.apiKey.create.mock.calls[0][0].data;
    expect(data.publicKey).toMatch(/^pk_live_[0-9a-f]{24}$/);
    expect(data.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.secret_key).toMatch(/^sk_live_/);
    expect(data.secretHash).not.toContain(res.secret_key!);
    expect(data.scopeIds).toEqual([40n, 41n]);
    expect(res).toMatchObject({
      id: 88,
      key_type: 'SECRET',
      scopes: ['TRIP_READ', 'BOOKING_WRITE'],
    });
    // Flat: no nested `data` (the global interceptor adds the outer one).
    expect(res).not.toHaveProperty('data');
    // The only secret in the response is the one-time `secret_key`.
    expect(Object.keys(res).filter((k) => k.includes('secret'))).toEqual([
      'secret_key',
    ]);
  });

  it('returns no secret for a publishable key', async () => {
    const res = await service.create(staff(), {
      key_type: 'PUBLISHABLE',
      allowed_origins: [],
      scopes: [],
      is_active: true,
    });
    expect(res.secret_key).toBeNull();
  });

  it('rejects an agent from another tenant', async () => {
    db.agent.findFirst.mockResolvedValue(null);
    await expect(
      service.create(staff(), {
        key_type: 'AGENT',
        agent_id: 999,
        allowed_origins: [],
        scopes: [],
        is_active: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.agent.findFirst.mock.calls[0][0].where).toEqual({
      id: 999n,
      tenantId: 1n,
    });
  });

  it('refuses to issue a key for a suspended agent', async () => {
    db.agent.findFirst.mockResolvedValue({
      id: 101n,
      status: { code: 'SUSPENDED' },
    });
    await expect(
      service.create(staff(), {
        key_type: 'AGENT',
        agent_id: 101,
        allowed_origins: [],
        scopes: [],
        is_active: true,
      }),
    ).rejects.toThrow('Agent 101 is not active');
    expect(db.apiKey.create).not.toHaveBeenCalled();
  });

  it('lists keys without any secret material', async () => {
    const res = await service.list(staff(), { page: 1, limit: 20 });
    expect(res.data[0]).toMatchObject({ scopes: ['TRIP_READ', 'BOOKING_WRITE'] });
    expect(Object.keys(res.data[0]!)).not.toContain('secret_hash');
    expect(db.apiKey.findMany.mock.calls[0][0].select.secretHash).toBeUndefined();
  });
});

describe('WebhooksService', () => {
  let db: any;
  let service: WebhooksService;
  const row = {
    id: 19n,
    tenantId: 1n,
    url: 'https://erp.greenline.com.bd/api/webhook',
    eventTypeIds: [50n, 51n],
    isActive: true,
  };

  beforeEach(() => {
    db = {
      ...lookupDb(),
      webhookEndpoint: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(row),
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([row]),
      },
    };
    const access = { resolve: vi.fn().mockResolvedValue(1n) };
    service = new WebhooksService(db, access as any, new LookupResolver(db));
  });

  it('registers an endpoint and returns the signing secret once', async () => {
    const res = await service.create(staff(), {
      url: row.url,
      event_types: ['BOOKING_CONFIRMED', 'TRIP_DELAYED'],
      is_active: true,
    });
    const data = db.webhookEndpoint.create.mock.calls[0][0].data;
    expect(data.eventTypeIds).toEqual([50n, 51n]);
    expect(data.secret).toMatch(/^whsec_/);
    expect(res).toMatchObject({
      id: 19,
      event_types: ['BOOKING_CONFIRMED', 'TRIP_DELAYED'],
      secret: data.secret,
    });
  });

  it('refuses a second subscription to the same URL with 409', async () => {
    db.webhookEndpoint.findFirst.mockResolvedValue({ id: 19n });
    const err = await service
      .create(staff(), {
        url: row.url,
        event_types: ['BOOKING_CONFIRMED'],
        is_active: true,
      })
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(db.webhookEndpoint.findFirst.mock.calls[0][0].where).toEqual({
      tenantId: 1n,
      url: row.url,
    });
    expect(db.webhookEndpoint.create).not.toHaveBeenCalled();
  });

  it('never selects or returns the secret when listing', async () => {
    const res = await service.list(staff(), { page: 1, limit: 20 });
    expect(db.webhookEndpoint.findMany.mock.calls[0][0].select.secret).toBeUndefined();
    expect(Object.keys(res.data[0]!)).not.toContain('secret');
  });
});

describe('request schemas', () => {
  it('requires at least one profile field', () => {
    expect(updateProfileSchema.safeParse({}).success).toBe(false);
    expect(updateProfileSchema.safeParse({ consent_marketing: false }).success).toBe(true);
  });

  it('ignores read-only profile fields', () => {
    const parsed = updateProfileSchema.parse({ id: 1, tenant_id: 2, display_name: 'A' });
    expect(parsed).toEqual({ display_name: 'A' });
  });

  it('validates a saved traveler', () => {
    const ok = createSavedTravelerSchema.parse({
      name: 'Fatima Begum',
      gender: 'FEMALE',
      nationality: 'bd',
      date_of_birth: '1992-05-14',
    });
    expect(ok).toMatchObject({ nationality: 'BD', traveler_type: 'ADULT' });

    const bad = [
      { gender: 'X' },
      { date_of_birth: '1992-13-40' },
      { date_of_birth: '2999-01-01' },
      { nationality: 'BGD' },
    ];
    for (const patch of bad) {
      expect(
        createSavedTravelerSchema.safeParse({
          name: 'Fatima',
          gender: 'FEMALE',
          nationality: 'BD',
          ...patch,
        }).success,
      ).toBe(false);
    }
  });

  it('API key rules: AGENT needs agent_id, others must not have one, origins are clean', () => {
    const base = { allowed_origins: [], scopes: [] };
    expect(createApiKeySchema.safeParse({ ...base, key_type: 'AGENT' }).success).toBe(false);
    expect(
      createApiKeySchema.safeParse({ ...base, key_type: 'SECRET', agent_id: 1 }).success,
    ).toBe(false);
    expect(
      createApiKeySchema.safeParse({ ...base, key_type: 'AGENT', agent_id: 1 }).success,
    ).toBe(true);
    expect(
      createApiKeySchema.safeParse({ key_type: 'SECRET', scopes: ['NOPE'] }).success,
    ).toBe(false);
    expect(
      createApiKeySchema.parse({
        key_type: 'PUBLISHABLE',
        allowed_origins: ['https://greenline.com.bd/'],
      }).allowed_origins,
    ).toEqual(['https://greenline.com.bd']);
    expect(
      createApiKeySchema.safeParse({
        key_type: 'PUBLISHABLE',
        allowed_origins: ['https://greenline.com.bd/path'],
      }).success,
    ).toBe(false);
  });

  it.each([
    ['https://erp.greenline.com.bd/hook', true],
    ['http://erp.greenline.com.bd/hook', false],
    ['https://localhost/hook', false],
    ['https://127.0.0.1/hook', false],
    ['https://10.1.2.3/hook', false],
    ['https://192.168.0.5/hook', false],
    ['https://169.254.169.254/latest', false],
    ['https://[::1]/hook', false],
    ['https://user:pw@example.com/hook', false],
    ['not a url', false],
  ])('webhook url %s -> %s', (url, valid) => {
    expect(
      createWebhookSchema.safeParse({ url, event_types: ['BOOKING_CONFIRMED'] }).success,
    ).toBe(valid);
  });

  it('webhook needs known event types', () => {
    const url = 'https://example.com/h';
    expect(createWebhookSchema.safeParse({ url, event_types: [] }).success).toBe(false);
    expect(createWebhookSchema.safeParse({ url, event_types: ['NOPE'] }).success).toBe(false);
  });
});

describe('corner cases', () => {
  it('caps saved travelers per profile', async () => {
    const db: any = {
      ...lookupDb(),
      savedTraveler: {
        count: vi.fn().mockResolvedValue(MAX_SAVED_TRAVELERS),
        create: vi.fn(),
      },
    };
    const service = new CustomersService(db, new LookupResolver(db));
    const err = await service
      .createSavedTraveler(customer, {
        name: 'One Too Many',
        gender: 'MALE',
        nationality: 'BD',
        traveler_type: 'ADULT',
      })
      .catch((e) => e);
    expect(err.getStatus()).toBe(422);
    expect(db.savedTraveler.create).not.toHaveBeenCalled();
  });

  it('rejects dates of birth before 1900', () => {
    expect(
      createSavedTravelerSchema.safeParse({
        name: 'Old Timer',
        gender: 'MALE',
        nationality: 'BD',
        date_of_birth: '0001-01-01',
      }).success,
    ).toBe(false);
  });

  it.each([
    ['https://Greenline.COM.bd', 'https://greenline.com.bd'],
    ['https://greenline.com.bd:443/', 'https://greenline.com.bd'],
    ['http://localhost:3000', 'http://localhost:3000'],
  ])('normalises origin %s to %s', (input, expected) => {
    expect(
      createApiKeySchema.parse({ key_type: 'PUBLISHABLE', allowed_origins: [input] })
        .allowed_origins,
    ).toEqual([expected]);
  });

  it.each([
    'https://localhost./hook',
    'https://intranet/hook',
    'https://224.0.0.1/hook',
    'https://255.255.255.255/hook',
    'https://198.18.0.1/hook',
    'https://0.0.0.0/hook',
    'https://2130706433/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://[fe80::1]/hook',
    'https://[fd00::1]/hook',
    'https://metadata.google.internal/hook',
  ])('blocks internal webhook target %s', (url) => {
    expect(
      createWebhookSchema.safeParse({ url, event_types: ['BOOKING_CONFIRMED'] })
        .success,
    ).toBe(false);
  });

  it('rejects an X-Tenant-ID beyond BIGINT with 400, not a database 500', async () => {
    const access = new TenantAccessService({} as any);
    const admin = staff({ isSuperAdmin: true, tenantId: null });
    for (const header of ['9223372036854775808', '99999999999999999999999', '1e3', '-1']) {
      await expect(
        access.resolve(admin, 'apikey.manage', header, true),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('bounds the page number so the offset stays a safe integer', () => {
    expect(listQuerySchema.safeParse({ page: '100001' }).success).toBe(false);
    expect(listQuerySchema.safeParse({ page: '100000' }).success).toBe(true);
  });
});
