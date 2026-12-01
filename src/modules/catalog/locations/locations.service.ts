import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { LocationListQueryType } from '../dto/location.dto.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { DatabaseService } from '../../../database/database.service.js';

type SortDirection = 'asc' | 'desc';

/** API sort field (snake_case) → Location model field. */
const SORT_FIELDS: Record<string, string> = {
  id: 'id',
  code: 'code',
  name: 'name',
  parent_id: 'parentId',
};

type LocationWhere = {
  parentId?: bigint;
  locationTypeId?: bigint;
  locationType?: { code: string };
  OR?: Array<
    | { name: { contains: string; mode: 'insensitive' } }
    | { code: { contains: string; mode: 'insensitive' } }
  >;
};

@Injectable()
export class LocationsService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Lists locations. Locations are platform-wide catalog data (not tenant
   * scoped), so any authenticated user may read them.
   */
  async getLocations(query: LocationListQueryType, user?: AuthUser) {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }

    const locations = await this.db.location.findMany({
      where: this.buildWhere(query),
      orderBy: this.buildOrderBy(query.sort),
      include: {
        locationType: { select: { id: true, code: true, label: true } },
        parent: { select: { id: true, code: true, name: true } },
      },
    });

    return locations.map((l) => ({
      id: Number(l.id),
      code: l.code,
      name: l.name,
      latitude: Number(l.latitude),
      longitude: Number(l.longitude),
      location_type: {
        id: Number(l.locationType.id),
        code: l.locationType.code,
        label: l.locationType.label,
      },
      parent: l.parent
        ? { id: Number(l.parent.id), code: l.parent.code, name: l.parent.name }
        : null,
    }));
  }

  private buildWhere(query: LocationListQueryType): LocationWhere {
    const where: LocationWhere = {};

    if (query.parent_id) {
      where.parentId = BigInt(query.parent_id);
    }

    // Location type accepts a numeric lookup id or a code (case-insensitive).
    const type = query.location_type?.trim();
    if (type) {
      if (/^\d+$/.test(type)) {
        where.locationTypeId = BigInt(type);
      } else {
        where.locationType = { code: type.toUpperCase() };
      }
    }

    const term = query.search?.trim();
    if (term) {
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { code: { contains: term, mode: 'insensitive' } },
      ];
    }

    return where;
  }

  /** Builds `orderBy` from `field:direction`; unknown fields sort by name. */
  private buildOrderBy(sort?: string): Record<string, SortDirection> {
    const [rawField = '', rawDirection] = (sort ?? '').split(':');
    const direction: SortDirection =
      rawDirection?.toLowerCase() === 'desc' ? 'desc' : 'asc';
    const field = rawField.trim().toLowerCase();

    for (const [apiField, modelField] of Object.entries(SORT_FIELDS)) {
      if (field === apiField || field === apiField.replaceAll('_', '')) {
        return { [modelField]: direction };
      }
    }
    return { name: direction };
  }
}
