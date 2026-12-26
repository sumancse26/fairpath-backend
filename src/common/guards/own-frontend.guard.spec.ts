import { describe, expect, it } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OwnFrontendGuard } from './own-frontend.guard.js';

const run = (secret: string | undefined, header: string | undefined) =>
  new OwnFrontendGuard({
    get: () => secret,
  } as unknown as ConfigService).canActivate({
    switchToHttp: () => ({ getRequest: () => ({ get: () => header }) }),
  } as unknown as ExecutionContext);

describe('OwnFrontendGuard', () => {
  it('lets our server through', () => {
    expect(run('s3cret', 's3cret')).toBe(true);
  });

  it.each([
    ['s3cret', undefined],
    ['s3cret', 'wrong!'],
    [undefined, undefined],
    [undefined, ''],
  ])('refuses secret=%s header=%s', (secret, header) => {
    expect(() => run(secret, header)).toThrow('marketplace');
  });
});
