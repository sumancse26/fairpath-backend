import { describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  checkEndpoint,
  configProblem,
  connectionLimit,
  isPrivateHost,
  redactSecrets,
} from './common/supplier-rules.js';
import {
  createSupplierConnectionSchema,
  externalMappingListQuerySchema,
  supplierConnectionListQuerySchema,
} from './dto/supplier.dto.js';
import {
  SupplierConnectionsService,
  toConnection,
} from './connections/supplier-connections.service.js';
import { toMapping } from './mappings/external-mappings.service.js';

describe('checkEndpoint', () => {
  it('normalises a clean https URL', () => {
    expect(checkEndpoint('https://api.supplier.example/v1/', true)).toEqual({
      url: 'https://api.supplier.example/v1',
    });
    expect(checkEndpoint('https://api.supplier.example', true)).toEqual({
      url: 'https://api.supplier.example',
    });
  });

  it('refuses credentials, queries and fragments in the URL', () => {
    for (const bad of [
      'https://user:pw@api.example/v1',
      'https://api.example/v1?api_key=abc',
      'https://api.example/v1#x',
    ]) {
      expect(checkEndpoint(bad, false)).toHaveProperty('problem');
    }
  });

  it('refuses things that are not http(s) URLs', () => {
    for (const bad of [
      'ftp://x.example',
      'javascript:alert(1)',
      'api.example',
      '',
    ]) {
      expect(checkEndpoint(bad, false)).toHaveProperty('problem');
    }
  });

  it('allows http and local hosts outside production only', () => {
    expect(checkEndpoint('http://localhost:4000/v1', false)).toEqual({
      url: 'http://localhost:4000/v1',
    });
    expect(checkEndpoint('http://api.example/v1', true)).toHaveProperty(
      'problem',
    );
    expect(checkEndpoint('https://localhost/v1', true)).toHaveProperty(
      'problem',
    );
  });

  it('blocks private and metadata addresses in every spelling in production', () => {
    for (const host of [
      'https://127.0.0.1/',
      'https://10.1.2.3/',
      'https://192.168.0.5/',
      'https://172.20.1.1/',
      'https://169.254.169.254/latest',
      'https://2130706433/', // decimal 127.0.0.1
      'https://0x7f.1/', // hex
      'https://[::1]/',
      'https://[fd00::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://db.internal/',
    ]) {
      expect(checkEndpoint(host, true), host).toHaveProperty('problem');
    }
    expect(checkEndpoint('https://8.8.8.8/v1', true)).toHaveProperty('url');
    expect(checkEndpoint('https://172.32.0.1/v1', true)).toHaveProperty('url');
  });
});

describe('isPrivateHost', () => {
  it('knows the private ranges and not the public ones', () => {
    expect(isPrivateHost('100.64.0.1')).toBe(true);
    expect(isPrivateHost('0.0.0.0')).toBe(true);
    expect(isPrivateHost('fe80::1')).toBe(true);
    expect(isPrivateHost('api.supplier.example')).toBe(false);
    expect(isPrivateHost('1.1.1.1')).toBe(false);
  });
});

describe('redactSecrets', () => {
  it('masks credential keys at any depth, keeps the rest', () => {
    expect(
      redactSecrets({
        timeout_ms: 5000,
        headers: {
          'X-Api-Key': 'abc',
          Accept: 'json',
          Authorization: 'Bearer z',
        },
        oauth: { client_secret: 's', client_id: 'id', token_url: 'u' },
        list: [{ password: 'p', name: 'n' }],
        empty: { token: null },
      }),
    ).toEqual({
      timeout_ms: 5000,
      headers: { 'X-Api-Key': '***', Accept: 'json', Authorization: '***' },
      oauth: { client_secret: '***', client_id: 'id', token_url: '***' },
      list: [{ password: '***', name: 'n' }],
      empty: { token: null },
    });
  });
});

describe('configProblem', () => {
  it('accepts a normal config and refuses oversize, deep or non-object ones', () => {
    expect(configProblem({ timeout_ms: 5000, retries: 2 })).toBeNull();
    expect(configProblem({ blob: 'x'.repeat(9000) })).toMatch(/bytes/);
    expect(configProblem({ a: { b: { c: { d: { e: { f: 1 } } } } } })).toMatch(
      /nested/,
    );
    expect(configProblem([])).toMatch(/object/);
    expect(configProblem(null)).toMatch(/object/);
  });
});

describe('connectionLimit', () => {
  it('reads max_connections; null or missing means unlimited', () => {
    expect(connectionLimit({ max_connections: 20 })).toBe(20);
    expect(connectionLimit({ max_connections: 0 })).toBe(0);
    expect(connectionLimit({ max_connections: null })).toBeNull();
    expect(connectionLimit(null)).toBeNull();
    expect(connectionLimit({ max_connections: -3 })).toBeNull();
  });
});

describe('create body', () => {
  const body = {
    product_type_id: 1,
    supplier_name: ' Bangladesh Railway CRS ',
    supply_mode_id: 11,
    api_endpoint: 'https://api.supplier.example/v1',
    auth_type_id: 12,
    status_id: 13,
  };

  it('trims names and defaults config to {}', () => {
    const r = createSupplierConnectionSchema.parse(body);
    expect(r.supplier_name).toBe('Bangladesh Railway CRS');
    expect(r.supply_mode_id).toBe(11);
    expect(r.status_id).toBe(13);
    expect(r.config).toEqual({});
  });

  it('ignores read-only fields so a response can be posted back', () => {
    const r = createSupplierConnectionSchema.parse({
      ...body,
      id: 7,
      tenant_id: 99,
      created_at: '2026-04-10T10:00:00Z',
      version: 3,
    });
    expect(r).not.toHaveProperty('tenant_id');
    expect(r).not.toHaveProperty('id');
  });

  it('requires the fields the database needs', () => {
    for (const key of Object.keys(body)) {
      const { [key as keyof typeof body]: _drop, ...rest } = body;
      expect(createSupplierConnectionSchema.safeParse(rest).success, key).toBe(
        false,
      );
    }
    expect(
      createSupplierConnectionSchema.safeParse({ ...body, supplier_name: 'x' })
        .success,
    ).toBe(false);
    expect(
      createSupplierConnectionSchema.safeParse({ ...body, config: [] }).success,
    ).toBe(false);
    expect(
      createSupplierConnectionSchema.safeParse({
        ...body,
        config: { blob: 'x'.repeat(9000) },
      }).success,
    ).toBe(false);
  });
});

describe('list queries', () => {
  it('coerces paging and rejects out-of-range values', () => {
    expect(supplierConnectionListQuerySchema.parse({}).limit).toBe(20);
    expect(
      supplierConnectionListQuerySchema.safeParse({ limit: '1000' }).success,
    ).toBe(false);
    expect(
      supplierConnectionListQuerySchema.parse({ status_id: '13' }).status_id,
    ).toBe(13);
    expect(
      supplierConnectionListQuerySchema.safeParse({ status_id: 'ACTIVE' })
        .success,
    ).toBe(false);
  });

  it('filters mappings by ids only', () => {
    const q = (entity_type_id: string) =>
      externalMappingListQuerySchema.safeParse({ entity_type_id });
    expect(q('5').data?.entity_type_id).toBe(5);
    expect(q('location').success).toBe(false);
    expect(q('0').success).toBe(false);
    expect(
      externalMappingListQuerySchema.safeParse({ connection_id: '0' }).success,
    ).toBe(false);
  });
});

describe('response shapes', () => {
  it('masks config credentials in a connection', () => {
    const out = toConnection({
      id: 7n,
      tenantId: 1n,
      productTypeId: 1n,
      supplierName: 'X',
      apiEndpoint: 'https://a.example',
      config: { headers: { Authorization: 'Bearer z' }, timeout_ms: 1 },
      createdAt: new Date('2026-04-10T10:00:00Z'),
      version: 1,
      supplyModeId: 11n,
      authTypeId: 12n,
      statusId: 13n,
    });
    expect(out.config).toEqual({
      headers: { Authorization: '***' },
      timeout_ms: 1,
    });
    expect(out.created_at).toBe('2026-04-10T10:00:00.000Z');
  });

  it('gives mappings a lower-case entity type and an object for empty metadata', () => {
    expect(
      toMapping({
        id: 401n,
        tenantId: 1n,
        connectionId: 7n,
        internalId: 501n,
        externalCode: 'EXT_LOC_DHAKA_CENTRAL',
        metadata: null,
        entityTypeId: 21n,
      }),
    ).toEqual({
      id: 401,
      tenant_id: 1,
      connection_id: 7,
      entity_type_id: 21,
      internal_id: 501,
      external_code: 'EXT_LOC_DHAKA_CENTRAL',
      metadata: {},
    });
  });
});

describe('SupplierConnectionsService.create', () => {
  const dto = createSupplierConnectionSchema.parse({
    product_type_id: 1,
    supplier_name: 'Bangladesh Railway CRS',
    supply_mode_id: 11,
    api_endpoint: 'https://api.supplier.example/v1',
    auth_type_id: 12,
    status_id: 13,
  });
  const user = { id: '5', isSuperAdmin: true } as never;
  const created = {
    id: 7n,
    tenantId: 1n,
    productTypeId: 1n,
    supplierName: 'Bangladesh Railway CRS',
    apiEndpoint: 'https://api.supplier.example/v1',
    config: {},
    createdAt: new Date('2026-04-10T10:00:00Z'),
    version: 1,
    supplyModeId: 11n,
    authTypeId: 12n,
    statusId: 13n,
  };

  function build(
    over: {
      offered?: boolean;
      feature?: { config: unknown } | null;
      used?: number;
      duplicate?: boolean;
      env?: string;
      modeCode?: string;
      badLookup?: boolean;
    } = {},
  ) {
    const tx = {
      $executeRaw: vi.fn(),
      supplierConnection: {
        count: vi.fn().mockResolvedValue(over.used ?? 0),
        findFirst: vi
          .fn()
          .mockResolvedValue(over.duplicate ? { id: 3n } : null),
        create: vi.fn().mockResolvedValue(created),
      },
    };
    const db = {
      tenantProductType: {
        findFirst: vi
          .fn()
          .mockResolvedValue(
            over.offered === false ? null : { productTypeId: 1n },
          ),
      },
      planFeature: {
        findFirst: vi
          .fn()
          .mockResolvedValue(
            over.feature === undefined
              ? { config: { max_connections: 20 } }
              : over.feature,
          ),
      },
      $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = vi.fn();
    const service = new SupplierConnectionsService(
      db as never,
      { resolve: vi.fn().mockResolvedValue(1n) } as never,
      { requireUser: (u: unknown) => u, audit } as never,
      {
        assertId: vi.fn((_group: string, id: bigint) =>
          over.badLookup
            ? Promise.reject(new BadRequestException('Invalid lookup'))
            : Promise.resolve(id),
        ),
        codesOf: vi.fn((ids: bigint[]) =>
          Promise.resolve(
            new Map(
              ids.map((id) => [id, over.modeCode ?? 'SUPPLIER_REALTIME']),
            ),
          ),
        ),
      } as never,
      { get: vi.fn().mockReturnValue(over.env ?? 'test') } as never,
    );
    return { service, tx, db, audit };
  }

  it('creates the connection, audits it and returns the API shape', async () => {
    const { service, tx, audit } = build();
    const out = await service.create(user, dto);
    expect(out).toMatchObject({
      id: 7,
      tenant_id: 1,
      supply_mode_id: 11,
    });
    expect(tx.supplierConnection.create).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        entity: 'SUPPLIER_CONNECTION',
        action: 'CREATE',
      }),
    );
  });

  it('refuses a plan without SUPPLIER_INTEGRATION with 403', async () => {
    const { service, tx } = build({ feature: null });
    await expect(service.create(user, dto)).rejects.toThrow(ForbiddenException);
    expect(tx.supplierConnection.create).not.toHaveBeenCalled();
  });

  it('refuses a product type the tenant does not offer with 400', async () => {
    const { service } = build({ offered: false });
    await expect(service.create(user, dto)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('stops at the plan limit with 422, and allows unlimited plans', async () => {
    const full = build({
      feature: { config: { max_connections: 2 } },
      used: 2,
    });
    await expect(full.service.create(user, dto)).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(full.tx.supplierConnection.create).not.toHaveBeenCalled();

    const open = build({
      feature: { config: { max_connections: null } },
      used: 500,
    });
    await expect(open.service.create(user, dto)).resolves.toBeDefined();
  });

  it('refuses the same supplier twice with 409', async () => {
    const { service, tx } = build({ duplicate: true });
    await expect(service.create(user, dto)).rejects.toThrow(ConflictException);
    expect(tx.supplierConnection.create).not.toHaveBeenCalled();
  });

  it('refuses an id from the wrong lookup group with 400', async () => {
    const { service, tx } = build({ badLookup: true });
    await expect(service.create(user, dto)).rejects.toThrow(
      BadRequestException,
    );
    expect(tx.supplierConnection.create).not.toHaveBeenCalled();
  });

  it('refuses the PLATFORM_OWNED supply mode, and a private endpoint in production', async () => {
    await expect(
      build({ modeCode: 'PLATFORM_OWNED' }).service.create(user, dto),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      build({ env: 'production' }).service.create(user, {
        ...dto,
        api_endpoint: 'https://169.254.169.254/latest',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
