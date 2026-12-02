import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TenantResolver } from './tenant-resolver.service.js';
import { pickTenantId } from './customer-auth.controller.js';
import { sendOtpSchema, verifyOtpSchema } from '../dto/otp.dto.js';

describe('TenantResolver', () => {
  let db: any;
  let resolver: TenantResolver;

  const tenant = (code: string, name = 'Green Line Paribahan') => ({
    name,
    status: { code },
  });

  beforeEach(() => {
    db = {
      apiKey: { findFirst: vi.fn().mockResolvedValue(null) },
      salesDomain: { findFirst: vi.fn().mockResolvedValue(null) },
      tenant: { findUnique: vi.fn().mockResolvedValue(tenant('ACTIVE')) },
    };
    resolver = new TenantResolver(db);
  });

  describe('X-Tenant-ID (no key, no domain)', () => {
    it('resolves the tenant from the header alone', async () => {
      await expect(
        resolver.resolve({ tenantId: '1', host: 'localhost:3000' }),
      ).resolves.toEqual({
        id: 1n,
        name: 'Green Line Paribahan',
        status: 'ACTIVE',
      });
      expect(db.tenant.findUnique.mock.calls[0][0].where).toEqual({ id: 1n });
    });

    it('answers 404 for a tenant that does not exist', async () => {
      db.tenant.findUnique.mockResolvedValue(null);
      await expect(resolver.resolve({ tenantId: '999' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('refuses a terminated or not-yet-approved tenant', async () => {
      for (const code of ['TERMINATED', 'PENDING', 'APPLIED', 'UNDER_REVIEW']) {
        db.tenant.findUnique.mockResolvedValueOnce(tenant(code));
        await expect(resolver.resolve({ tenantId: '1' })).rejects.toBeInstanceOf(
          ForbiddenException,
        );
      }
    });

    it('lets a suspended tenant through for its callers to decide', async () => {
      db.tenant.findUnique.mockResolvedValue(tenant('SUSPENDED'));
      await expect(resolver.resolve({ tenantId: '1' })).resolves.toMatchObject({
        status: 'SUSPENDED',
      });
    });

    it.each(['abc', '0', '-1', '1.5', '99999999999999999999'])(
      'rejects X-Tenant-ID %s with 400',
      async (value) => {
        await expect(
          resolver.resolve({ tenantId: value }),
        ).rejects.toBeInstanceOf(BadRequestException);
      },
    );

    it('treats a blank header as absent', async () => {
      await expect(resolver.resolve({ tenantId: '  ' })).rejects.toThrow(
        /could not be resolved/,
      );
    });
  });

  describe('precedence', () => {
    it('uses the API key when there is one', async () => {
      db.apiKey.findFirst.mockResolvedValue({ tenantId: 2n, allowedOrigins: [] });
      await expect(resolver.resolve({ apiKey: 'pk_live_x' })).resolves.toMatchObject({
        id: 2n,
      });
    });

    it('accepts an X-Tenant-ID that agrees with the API key', async () => {
      db.apiKey.findFirst.mockResolvedValue({ tenantId: 2n, allowedOrigins: [] });
      await expect(
        resolver.resolve({ apiKey: 'pk_live_x', tenantId: '2' }),
      ).resolves.toMatchObject({ id: 2n });
    });

    it('refuses an X-Tenant-ID that contradicts the API key', async () => {
      db.apiKey.findFirst.mockResolvedValue({ tenantId: 2n, allowedOrigins: [] });
      await expect(
        resolver.resolve({ apiKey: 'pk_live_x', tenantId: '1' }),
      ).rejects.toThrow(/does not match/);
    });

    it('refuses an X-Tenant-ID that contradicts the verified domain', async () => {
      db.salesDomain.findFirst.mockResolvedValue({ tenantId: 3n });
      await expect(
        resolver.resolve({ origin: 'https://shop.example.com', tenantId: '1' }),
      ).rejects.toThrow(/does not match/);
    });

    it('still refuses an invalid API key instead of falling back to the header', async () => {
      await expect(
        resolver.resolve({ apiKey: 'pk_live_wrong', tenantId: '1' }),
      ).rejects.toThrow('Invalid API key');
    });

    it('explains every option when nothing identifies the tenant', async () => {
      await expect(resolver.resolve({ host: 'localhost:3000' })).rejects.toThrow(
        /X-Tenant-ID, a publishable X-API-Key, or use a verified tenant domain/,
      );
    });
  });
});

describe('tenant_id in the OTP body', () => {
  it('is accepted as a number or a numeric string', () => {
    expect(sendOtpSchema.parse({ email: 'a@b.co', tenant_id: 1 }).tenant_id).toBe('1');
    expect(sendOtpSchema.parse({ email: 'a@b.co', tenant_id: ' 2 ' }).tenant_id).toBe('2');
    expect(
      verifyOtpSchema.parse({ email: 'a@b.co', otp: '123456', tenant_id: 3 }).tenant_id,
    ).toBe('3');
    expect(sendOtpSchema.parse({ email: 'a@b.co' }).tenant_id).toBeUndefined();
  });

  it.each([0, -1, 1.5, 'abc', '', true])('rejects tenant_id %s', (value) => {
    expect(
      sendOtpSchema.safeParse({ email: 'a@b.co', tenant_id: value }).success,
    ).toBe(false);
  });

  it('uses the body, the header, or both when they agree', () => {
    expect(pickTenantId('1', undefined)).toBe('1');
    expect(pickTenantId(undefined, '2')).toBe('2');
    expect(pickTenantId('1', '01')).toBe('1');
    expect(pickTenantId(undefined, '  ')).toBeUndefined();
  });

  it('refuses a body and header that disagree', () => {
    expect(() => pickTenantId('1', '2')).toThrow(/does not match/);
    expect(() => pickTenantId('1', 'abc')).toThrow(/does not match/);
  });
});
