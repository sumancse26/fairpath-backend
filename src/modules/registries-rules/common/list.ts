import { BadRequestException } from '@nestjs/common';

export interface Paginated<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; pages: number };
}

export function paginated<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
): Paginated<T> {
  return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 } };
}

/**
 * Parses `field:asc|desc` against an API-name -> column allow-list.
 * A 400 for unknown fields so typos are not silently ignored.
 */
export function parseSort(
  sort: string | undefined,
  allowed: Record<string, string>,
  fallback: { field: string; dir: 'asc' | 'desc' },
): { field: string; dir: 'asc' | 'desc' } {
  if (!sort) {
    return fallback;
  }
  const [name, dirRaw = 'asc', ...rest] = sort.split(':');
  const dir = dirRaw.toLowerCase();
  if (rest.length > 0 || (dir !== 'asc' && dir !== 'desc')) {
    throw new BadRequestException('sort must look like field:asc or field:desc');
  }
  const field = allowed[name!];
  if (!field) {
    throw new BadRequestException(
      `Cannot sort by "${name}"; allowed: ${Object.keys(allowed).join(', ')}`,
    );
  }
  return { field, dir };
}
