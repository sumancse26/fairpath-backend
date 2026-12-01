import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { LocationsService } from './locations.service.js';
import { locationListQuerySchema } from '../dto/location.dto.js';
import type { AuthUser } from '../../auth/types/auth.types.js';

describe('LocationsService', () => {
  let service: LocationsService;
  let mockDb: any;

  const user: AuthUser = {
    id: '10',
    email: 'staff@tenant1.com',
    fullName: 'Staff',
    phone: null,
    status: '15',
    isSuperAdmin: false,
    roleId: '2',
    roleName: 'Tenant Admin',
    tenantId: '1',
    tenantName: 'Tenant One',
    branchId: null,
  };

  const row = {
    id: 7n,
    parentId: 1n,
    code: 'DHK-GAB',
    name: 'Gabtoli',
    locationTypeId: 3n,
    latitude: { toString: () => '23.7806000' },
    longitude: { toString: () => '90.3440000' },
    timezoneId: 9n,
    locationType: { id: 3n, code: 'BUS_TERMINAL', label: 'Bus Terminal' },
    parent: { id: 1n, code: 'DHK', name: 'Dhaka' },
  };

  const parse = (q: Record<string, unknown>) =>
    locationListQuerySchema.parse(q);

  beforeEach(() => {
    mockDb = {
      location: { findMany: vi.fn().mockResolvedValue([row]) },
    };
    service = new LocationsService(mockDb);
  });

  it('requires an authenticated user', async () => {
    await expect(service.getLocations(parse({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('lists all locations sorted by name and maps the response', async () => {
    const result = await service.getLocations(parse({}), user);

    expect(mockDb.location.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {}, orderBy: { name: 'asc' } }),
    );
    expect(result).toEqual([
      {
        id: 7,
        code: 'DHK-GAB',
        name: 'Gabtoli',
        latitude: 23.7806,
        longitude: 90.344,
        location_type: { id: 3, code: 'BUS_TERMINAL', label: 'Bus Terminal' },
        parent: { id: 1, code: 'DHK', name: 'Dhaka' },
      },
    ]);
  });

  it('applies search, parent and location type filters and sort', async () => {
    await service.getLocations(
      parse({
        sort: 'code:desc',
        search: ' gab ',
        parent_id: '1',
        location_type: 'bus_terminal',
      }),
      user,
    );

    expect(mockDb.location.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          parentId: 1n,
          locationType: { code: 'BUS_TERMINAL' },
          OR: [
            { name: { contains: 'gab', mode: 'insensitive' } },
            { code: { contains: 'gab', mode: 'insensitive' } },
          ],
        },
        orderBy: { code: 'desc' },
      }),
    );
  });

  it('filters location type by numeric id', async () => {
    await service.getLocations(parse({ location_type: '3' }), user);
    expect(mockDb.location.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { locationTypeId: 3n } }),
    );
  });

  it('falls back to name for unknown sort fields', async () => {
    await service.getLocations(parse({ sort: 'bogus:desc' }), user);
    expect(mockDb.location.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { name: 'desc' } }),
    );
  });

  it('returns null parent for root locations', async () => {
    mockDb.location.findMany.mockResolvedValue([
      { ...row, parentId: null, parent: null },
    ]);
    const [location] = await service.getLocations(parse({}), user);
    expect(location.parent).toBeNull();
  });
});
