import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtlCache } from './ttl-cache.js';

describe('TtlCache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('serves cached values until they expire', async () => {
    vi.useFakeTimers();
    const cache = new TtlCache<string, number>(1000);
    const load = vi.fn().mockResolvedValue(1);

    await cache.getOrLoad('a', load);
    await cache.getOrLoad('a', load);
    expect(load).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1001);
    await cache.getOrLoad('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('collapses concurrent misses into one load', async () => {
    const cache = new TtlCache<string, number>(1000);
    const load = vi.fn().mockResolvedValue(7);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => cache.getOrLoad('k', load)),
    );
    expect(results).toEqual(Array(10).fill(7));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not cache failures', async () => {
    const cache = new TtlCache<string, number>(1000);
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce(3);

    await expect(cache.getOrLoad('k', load)).rejects.toThrow('db down');
    await expect(cache.getOrLoad('k', load)).resolves.toBe(3);
  });

  it('evicts the oldest entry beyond the size bound', async () => {
    const cache = new TtlCache<string, string>(1000, 2);
    const load = vi.fn(async () => 'v');

    await cache.getOrLoad('a', load);
    await cache.getOrLoad('b', load);
    await cache.getOrLoad('c', load);
    await cache.getOrLoad('a', load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('is a pass-through when the TTL is zero', async () => {
    const cache = new TtlCache<string, number>(0);
    const load = vi.fn().mockResolvedValue(1);

    await cache.getOrLoad('a', load);
    await cache.getOrLoad('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
