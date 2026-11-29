import { describe, expect, it } from 'vitest';
import { readTokenLifetimes } from './auth-settings.js';

const configWith = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as any;

describe('readTokenLifetimes', () => {
  it('uses safe defaults', () => {
    expect(readTokenLifetimes(configWith({}))).toEqual({
      accessTtl: '15m',
      refreshTtl: '7d',
      refreshAbsoluteTtl: '30d',
    });
  });

  it('reads overrides from the environment', () => {
    expect(
      readTokenLifetimes(
        configWith({
          JWT_EXPIRES_IN: '5m',
          JWT_REFRESH_EXPIRES_IN: '1d',
          JWT_REFRESH_ABSOLUTE_EXPIRES_IN: '14d',
        }),
      ),
    ).toEqual({ accessTtl: '5m', refreshTtl: '1d', refreshAbsoluteTtl: '14d' });
  });

  it('rejects malformed values at startup', () => {
    expect(() =>
      readTokenLifetimes(configWith({ JWT_EXPIRES_IN: 'soon' })),
    ).toThrow();
  });

  it('rejects a session cap shorter than one refresh token', () => {
    expect(() =>
      readTokenLifetimes(
        configWith({
          JWT_REFRESH_EXPIRES_IN: '7d',
          JWT_REFRESH_ABSOLUTE_EXPIRES_IN: '1d',
        }),
      ),
    ).toThrow(/must not be shorter/);
  });
});
