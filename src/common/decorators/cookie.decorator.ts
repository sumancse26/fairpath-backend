import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { readCookie } from '../utils/read-cookie.js';

/**
 * Extracts a cookie value by name from the request headers.
 *
 * @example
 * ```ts
 * @Get()
 * findAll(@Cookie('user_id') userId?: string) {}
 * ```
 */
export const Cookie = createParamDecorator(
  (name: string, ctx: ExecutionContext): string | undefined =>
    readCookie(ctx.switchToHttp().getRequest<Request>()?.headers?.cookie, name),
);
