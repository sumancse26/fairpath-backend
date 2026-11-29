import { describe, expect, it } from 'vitest';
import { readCookie } from './read-cookie.js';

describe('readCookie', () => {
  it('reads a cookie among several', () => {
    expect(readCookie('a=1; refresh_token=abc%20d; b=2', 'refresh_token')).toBe(
      'abc d',
    );
  });

  it('matches whole names only', () => {
    expect(readCookie('my_token=x', 'token')).toBeUndefined();
  });

  it('returns undefined for missing headers or cookies', () => {
    expect(readCookie(undefined, 'a')).toBeUndefined();
    expect(readCookie('b=1', 'a')).toBeUndefined();
  });

  it('returns undefined for malformed encoding', () => {
    expect(readCookie('a=%E0%A4%A', 'a')).toBeUndefined();
  });
});
