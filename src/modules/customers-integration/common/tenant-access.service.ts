import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { hasPermission } from '../../tenancy-access/feature-access/effective-access.js';
import { parseIdHeader } from './id.js';

/**
 * Decides which tenant a staff request acts on and whether the user may do it.
 *
 * - Platform super admins pick the tenant with the `tenant_id` cookie (or the
 *   `X-Tenant-ID` header when no cookie is sent).
 * - Everyone else is pinned to their own tenant and needs the permission
 *   (e.g. `apikey.manage`) on their role; a different `X-Tenant-ID` is refused.
 */
@Injectable()
export class TenantAccessService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * @returns the tenant to act on; `undefined` only for a super admin who sent
   *          no header and for whom a tenant is not `required` (list all).
   */
  async resolve(
    user: AuthUser | undefined,
    permission: string,
    tenantHeader: string | undefined,
    required: boolean,
  ): Promise<bigint | undefined> {
    const tenantId = await this.resolveTenant(user, tenantHeader, required);
    if (user!.isSuperAdmin) {
      return tenantId;
    }

    const granted = await hasPermission(
      this.db,
      { userId: user!.id, roleId: user!.roleId, tenantId: tenantId! },
      permission,
    );
    if (!granted) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
    return tenantId;
  }

  /**
   * The tenant scoping alone, for endpoints that check permissions per section.
   * `undefined` only for a super admin who named no tenant.
   */
  async resolveTenant(
    user: AuthUser | undefined,
    tenantHeader: string | undefined,
    required: boolean,
  ): Promise<bigint | undefined> {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }
    const requested = parseIdHeader(tenantHeader, 'X-Tenant-ID');

    if (user.isSuperAdmin) {
      if (requested === undefined) {
        if (required) {
          throw new BadRequestException(
            'Select a tenant first (tenant_id cookie) for platform staff',
          );
        }
        return undefined;
      }
      await this.assertTenantExists(requested);
      return requested;
    }

    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to a tenant');
    }
    const own = BigInt(user.tenantId);
    if (requested !== undefined && requested !== own) {
      throw new ForbiddenException('You cannot act on another tenant');
    }
    return own;
  }

  private async assertTenantExists(tenantId: bigint): Promise<void> {
    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
  }
}
