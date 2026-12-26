import { describe, expect, it, vi } from 'vitest';
import { HoldsService } from './holds.service.js';

describe('HoldsService.details', () => {
  it('looks a hold up only under its owner', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = Object.assign(Object.create(HoldsService.prototype), {
      db: { hold: { findFirst } },
    }) as HoldsService;

    await expect(
      service.details({ identityId: 1n, tenantId: 2n, profileId: 3n }, 9),
    ).rejects.toThrow('Hold 9 not found');
    expect(findFirst.mock.calls[0][0].where).toEqual({
      id: 9n,
      tenantId: 2n,
      profileId: 3n,
    });
  });
});
