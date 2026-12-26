import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

/**
 * Replaces `req.ip` with `X-Client-IP`, only for a caller that proves it is our
 * own frontend with `X-Proxy-Secret`. Anyone else could write any address.
 */
export function trustedClientIp(secret: string) {
  const expected = Buffer.from(secret);
  return (req: Request, _res: Response, next: NextFunction): void => {
    const given = Buffer.from(req.get('x-proxy-secret') ?? '');
    const ip = req.get('x-client-ip') ?? '';
    if (
      given.length === expected.length &&
      timingSafeEqual(given, expected) &&
      isIP(ip)
    ) {
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    }
    next();
  };
}
