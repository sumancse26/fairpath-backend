import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AttributeDefinitionsService } from './attribute-definitions.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CreateAttributeDefinitionDto } from '../dto/attribute-definition.dto.js';

const user = { id: '9', isSuperAdmin: true } as unknown as AuthUser;

const dto = (
  over: Partial<CreateAttributeDefinitionDto> = {},
): CreateAttributeDefinitionDto => ({
  product_type_id: null,
  entity_type: 'TRAVELER',
  key: 'passport_no',
  data_type: 'STRING',
  is_required: false,
  is_searchable: false,
  is_encrypted: false,
  visibility: 'PUBLIC',
  is_active: true,
  ...over,
});

describe('AttributeDefinitionsService.create', () => {
  const tx = {
    $executeRaw: vi.fn(),
    attributeDefinition: { findFirst: vi.fn(), create: vi.fn() },
  };
  const db = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    productType: { findUnique: vi.fn() },
  };
  const lookups = { idOf: vi.fn(async () => 1n) };
  const access = { assertPermission: vi.fn(), audit: vi.fn() };
  let svc: AttributeDefinitionsService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.assertPermission.mockResolvedValue(user);
    svc = new AttributeDefinitionsService(
      db as never,
      lookups as never,
      access as never,
    );
  });

  it('requires platform.config.manage', async () => {
    access.assertPermission.mockRejectedValue(new ForbiddenException());
    await expect(svc.create(user, dto())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(access.assertPermission).toHaveBeenCalledWith(
      user,
      'platform.config.manage',
    );
  });

  it('returns 409 for a duplicate key', async () => {
    tx.attributeDefinition.findFirst.mockResolvedValue({ id: 1n });
    await expect(svc.create(user, dto())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects encrypted + searchable', async () => {
    await expect(
      svc.create(
        user,
        dto({ is_encrypted: true, is_searchable: true, visibility: 'MASKED' }),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects encrypted + PUBLIC', async () => {
    await expect(
      svc.create(user, dto({ is_encrypted: true })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects validation that does not fit the data type', async () => {
    await expect(
      svc.create(user, dto({ data_type: 'ENUM', validation: {} })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('creates at schema_version 1 and audits', async () => {
    tx.attributeDefinition.findFirst.mockResolvedValue(null);
    tx.attributeDefinition.create.mockImplementation(async ({ data }) => ({
      ...data,
      id: 5n,
      entityType: { code: 'TRAVELER' },
      dataType: { code: 'STRING' },
      visibility: { code: 'PUBLIC' },
    }));
    const out = await svc.create(user, dto());
    expect(out).toMatchObject({ id: 5, key: 'passport_no', schema_version: 1 });
    expect(access.audit).toHaveBeenCalledOnce();
  });
});
