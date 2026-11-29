interface Entry<V> {
  value: Promise<V>;
  expiresAt: number;
}

/**
 * Small in-process cache with a time-to-live and a size bound.
 *
 * `getOrLoad()` also collapses concurrent misses for the same key into one
 * load, so a burst of requests for a cold key costs a single database query.
 * A failed load is never cached.
 */
export class TtlCache<K, V> {
  private readonly entries = new Map<K, Entry<V>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 10_000,
  ) {}

  async getOrLoad(key: K, load: () => Promise<V>): Promise<V> {
    if (this.ttlMs <= 0) {
      return load();
    }

    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const value = load();
    this.set(key, value, now);
    value.catch(() => {
      // Do not keep failures: the next caller retries.
      if (this.entries.get(key)?.value === value) {
        this.entries.delete(key);
      }
    });
    return value;
  }

  delete(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  private set(key: K, value: Promise<V>, now: number): void {
    this.entries.delete(key); // re-insert so Map order tracks recency
    this.entries.set(key, { value, expiresAt: now + this.ttlMs });

    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as K;
      this.entries.delete(oldest);
    }
  }
}
