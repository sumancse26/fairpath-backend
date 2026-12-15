import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { readCookie } from '../../../common/utils/read-cookie.js';

/**
 * The tenant a catalog request acts on: the `tenant_id` cookie, falling back
 * to the `X-Tenant-ID` header for clients that do not send cookies.
 *
 * This only says which tenant is *requested*. `TenantAccessService.resolve`
 * still pins non-super-admins to their own tenant and refuses any other, so a
 * forged cookie cannot reach another tenant's data.
 */
export const TenantScope = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const fromCookie = readCookie(req?.headers?.cookie, 'tenant_id')?.trim();
    if (fromCookie) {
      return fromCookie;
    }
    const header = req?.headers?.['x-tenant-id'];
    return Array.isArray(header) ? header[0] : header;
  },
);
