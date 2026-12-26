import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

/** Compares in constant time. */
export function sameSecret(expected: string, given: string | undefined) {
  const a = Buffer.from(expected);
  const b = Buffer.from(given ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Replaces `req.ip` with `X-Client-IP`, only for a caller that proves it is our
 * own frontend with `X-Proxy-Secret`. Anyone else could write any address.
 */
export function trustedClientIp(secret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const ip = req.get('x-client-ip') ?? '';
    if (sameSecret(secret, req.get('x-proxy-secret')) && isIP(ip)) {
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    }
    next();
  };
}
