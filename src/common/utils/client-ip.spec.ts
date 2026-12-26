import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { trustedClientIp } from './client-ip.js';

function run(headers: Record<string, string>): string {
  const req = {
    ip: '10.0.0.1',
    get: (name: string) => headers[name],
  } as unknown as Request;
  const next = vi.fn();
  trustedClientIp('s3cret')(req, {} as Response, next);
  expect(next).toHaveBeenCalledOnce();
  return req.ip!;
}

describe('trustedClientIp', () => {
  it('uses the visitor address sent with the right secret', () => {
    expect(
      run({ 'x-proxy-secret': 's3cret', 'x-client-ip': '203.0.113.9' }),
    ).toBe('203.0.113.9');
  });

  it.each([
    ['no secret', { 'x-client-ip': '203.0.113.9' }],
    ['wrong secret', { 'x-proxy-secret': 'guess!', 'x-client-ip': '1.2.3.4' }],
    ['not an address', { 'x-proxy-secret': 's3cret', 'x-client-ip': 'me' }],
  ])('keeps the connection address: %s', (_, headers) => {
    expect(run(headers as Record<string, string>)).toBe('10.0.0.1');
  });
});
