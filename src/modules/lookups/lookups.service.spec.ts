import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LookupsService } from './lookups.service.js';
import { lookupQuerySchema } from './dto/lookup.dto.js';

describe('LookupsService', () => {
  let service: LookupsService;
  let mockDb: any;

  const dtl = (id: bigint, mst: bigint, code: string, sortOrder = 0) => ({
    id,
    lookupMstId: mst,
    productTypeId: null,
    code,
    label: code,
    sortOrder,
    metadata: null,
  });

  beforeEach(() => {
    mockDb = {
      lookupDtl: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            dtl(1n, 1n, 'APPLIED', 1),
            dtl(2n, 1n, 'ACTIVE', 2),
            dtl(10n, 2n, 'PREPAID'),
          ]),
      },
    };
    service = new LookupsService(mockDb);
  });

  describe('lookupQuerySchema', () => {
    it.each([
      [{ ids: '1' }, [1]],
      [{ ids: '1,2' }, [1, 2]],
      [{ ids: ['1', '2,3'] }, [1, 2, 3]],
      [{ ids: '2, 2 ,1' }, [2, 1]],
      [{ ids: '[3,2]' }, [3, 2]],
      [{ ids: '[3]' }, [3]],
    ])('parses %j', (input, expected) => {
      expect(lookupQuerySchema.parse(input).ids).toEqual(expected);
    });

    it.each([{}, { ids: '' }, { ids: '[]' }, { ids: 'abc' }, { ids: '0' }])(
      'rejects %j',
      (input) => {
        expect(lookupQuerySchema.safeParse(input).success).toBe(false);
      },
    );
  });

  it('queries active values of the requested groups', async () => {
    await service.getValues({ ids: [1, 2] });
    expect(mockDb.lookupDtl.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lookupMstId: { in: [1n, 2n] }, isActive: true },
      }),
    );
  });

  it('groups values by lookup id and keeps empty groups', async () => {
    const result = await service.getValues({ ids: [1, 2, 99] });
    expect(Object.keys(result)).toEqual(['1', '2', '99']);
    expect(result['1'].map((v) => v.code)).toEqual(['APPLIED', 'ACTIVE']);
    expect(result['2'][0]).toEqual({
      id: 10,
      code: 'PREPAID',
      label: 'PREPAID',
      sort_order: 0,
      product_type_id: null,
      metadata: null,
    });
    expect(result['99']).toEqual([]);
  });
});
