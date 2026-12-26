import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AuthenticationModule, TokenService } from '@nestjs/authentication';
import request from 'supertest';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard.js';
import { JwtAuthProvider } from '../../auth/jwt.provider.js';
import { AuthService } from '../../auth/auth.service.js';
import { DatabaseService } from '../../../database/database.service.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { CustomerAuth, StaffAuth, StaffOrCustomerAuth } from './customer-auth.decorator.js';
import { StaffOrCustomerProvider } from './staff-or-customer.provider.js';
import { CustomerJwtProvider } from './customer-jwt.provider.js';
import { CustomerTokenService } from './customer-token.service.js';

@Controller('staff-only')
class StaffController {
  @Get()
  get(@CurrentUser() user: { id: string }) {
    return { staff: user.id };
  }
}

@CustomerAuth()
@Controller('customer-only')
class CustomerController {
  @Get()
  get(@CurrentUser() user: { profileId: bigint }) {
    return { profile: user.profileId.toString() };
  }

  @Get('staff')
  @StaffAuth()
  staffOnly(@CurrentUser() user: { id: string }) {
    return { staff: user.id };
  }

  @Get('shared')
  @StaffOrCustomerAuth()
  shared(@CurrentUser() user: { id?: string; profileId?: bigint }) {
    return { who: user.profileId ? `customer:${user.profileId}` : `staff:${user.id}` };
  }
}

const STAFF_KEY = 's'.repeat(40);
const config = {
  get: (k: string) => (k === 'JWT_SECRET' ? STAFF_KEY : undefined),
  getOrThrow: () => STAFF_KEY,
};

describe('customer vs staff authentication', () => {
  let app: INestApplication;
  let moduleRefForTests: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>["compile"]>>;
  let staffToken: string;
  let customerToken: string;
  const profileLookup = vi.fn();
  const sessionLookup = vi.fn().mockResolvedValue({ id: 1n });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthenticationModule.forRoot({
          accessToken: { key: STAFF_KEY, ttl: '15m' },
          refreshToken: false,
        }),
      ],
      controllers: [StaffController, CustomerController],
      providers: [
        JwtAuthProvider,
        CustomerJwtProvider,
        StaffOrCustomerProvider,
        CustomerTokenService,
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: ConfigService, useValue: config },
        {
          provide: AuthService,
          useValue: {
            // Staff user 5 exists. A customer token must never reach this.
            validateUserById: vi.fn(async (id: string) =>
              id === '5' ? { id: '5' } : null,
            ),
          },
        },
        {
          provide: DatabaseService,
          useValue: {
            customerProfile: { findFirst: profileLookup },
            customerSession: { findFirst: sessionLookup },
          },
        },
      ],
    }).compile();

    moduleRefForTests = moduleRef;
    app = moduleRef.createNestApplication();
    await app.init();

    staffToken = (await moduleRef.get(TokenService).issue('5')).accessToken;
    // Identity 5 as well: the ids collide on purpose.
    customerToken = moduleRef
      .get(CustomerTokenService)
      .issue(5n, 1n, 9876n);
    profileLookup.mockResolvedValue({
      id: 9876n,
      identityId: 5n,
      tenantId: 1n,
      tenant: { status: { code: 'ACTIVE' } },
    });
  });

  afterAll(() => app.close());

  const get = (path: string, token?: string) =>
    request(app.getHttpServer())
      .get(path)
      .set(token ? { Authorization: `Bearer ${token}` } : {});

  it('refuses a customer token whose session was signed out', async () => {
    sessionLookup.mockResolvedValueOnce(null);
    expect((await get('/customer-only', customerToken)).status).toBe(401);
  });

  it('lets a customer token into a customer route', async () => {
    const res = await get('/customer-only', customerToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ profile: '9876' });
  });

  it('refuses a customer token on a staff route, even when the ids collide', async () => {
    const res = await get('/staff-only', customerToken);
    expect(res.status).toBe(401);
  });

  it('refuses a staff token on a customer route', async () => {
    const res = await get('/customer-only', staffToken);
    expect(res.status).toBe(401);
  });

  it('still serves staff tokens on staff routes', async () => {
    const res = await get('/staff-only', staffToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ staff: '5' });
  });

  it('refuses a customer-typed token on a staff route even if signed with the staff key', async () => {
    // What a shared CUSTOMER_JWT_SECRET = JWT_SECRET would have produced.
    const forged = (
      await moduleRefForTests.get(TokenService).issue('5', {
        claims: { typ: 'customer' },
      })
    ).accessToken;
    expect((await get('/staff-only', forged)).status).toBe(401);
  });

  it('lets both staff and customer tokens into a shared route', async () => {
    const c = await get('/customer-only/shared', customerToken);
    expect(c.status).toBe(200);
    expect(c.body).toEqual({ who: 'customer:9876' });
    const st = await get('/customer-only/shared', staffToken);
    expect(st.status).toBe(200);
    expect(st.body).toEqual({ who: 'staff:5' });
    expect((await get('/customer-only/shared', 'garbage')).status).toBe(401);
    expect((await get('/customer-only/shared')).status).toBe(401);
  });

  it('keeps a staff-only method on a customer controller closed to customer tokens', async () => {
    expect((await get('/customer-only/staff', staffToken)).status).toBe(200);
    expect((await get('/customer-only/staff', customerToken)).status).toBe(401);
  });

  it('refuses requests without a token', async () => {
    expect((await get('/customer-only')).status).toBe(401);
    expect((await get('/staff-only')).status).toBe(401);
  });

  it('keeps a suspended tenant readable but closes a terminated one', async () => {
    const base = { id: 9876n, identityId: 5n, tenantId: 1n };
    profileLookup.mockResolvedValueOnce({
      ...base,
      tenant: { status: { code: 'SUSPENDED' } },
    });
    expect((await get('/customer-only', customerToken)).status).toBe(200);

    profileLookup.mockResolvedValueOnce({
      ...base,
      tenant: { status: { code: 'TERMINATED' } },
    });
    expect((await get('/customer-only', customerToken)).status).toBe(401);
  });

  it('refuses a customer token whose profile no longer exists', async () => {
    profileLookup.mockResolvedValueOnce(null);
    expect((await get('/customer-only', customerToken)).status).toBe(401);
  });
});
