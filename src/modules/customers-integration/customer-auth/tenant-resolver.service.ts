import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import { parseIdHeader } from '../common/id.js';
import { normalizeOrigin } from '../common/url-safety.js';

export interface TenantHints {
  apiKey?: string;
  origin?: string;
  host?: string;
  /** `X-Tenant-ID`: the tenant's public id, for clients with no key or domain. */
  tenantId?: string;
}

export interface ResolvedTenant {
  id: bigint;
  name: string;
  /** `ACTIVE`, or `SUSPENDED` (read-only: existing customers only). */
  status: 'ACTIVE' | 'SUSPENDED';
}

const OPEN_STATUSES = new Set(['ACTIVE', 'SUSPENDED']);
const PUBLISHABLE_KEY_CODE = 'PUBLISHABLE';

const trimSlash = (value: string) => value.trim().replace(/\/$/, '');

/**
 * Finds the tenant a customer request is for, never from the body. In order:
 *
 * 1. `X-API-Key`: the tenant's publishable key, embedded in its website or
 *    app (also enforces the key's allowed origins).
 * 2. The verified sales domain the request comes from (`Origin`, else `Host`).
 * 3. `X-Tenant-ID`: the tenant's id, for clients that have neither, such as a
 *    mobile app or Postman. Tenant ids are not secret and the customer still
 *    needs the emailed code, so this grants nothing a key would not.
 *
 * A key or domain is authoritative: an `X-Tenant-ID` naming another tenant is
 * refused rather than silently ignored.
 */
@Injectable()
export class TenantResolver {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Suspended tenants are returned too: SRS FR-A1 keeps them readable, so
   * their existing customers can still sign in. Callers decide what a
   * suspended tenant may do. Any other status is refused here.
   */
  async resolve(hints: TenantHints): Promise<ResolvedTenant> {
    const requested = parseIdHeader(hints.tenantId, 'X-Tenant-ID');
    const derived =
      (await this.fromApiKey(hints)) ?? (await this.fromDomain(hints));
    if (derived !== null && requested !== undefined && requested !== derived) {
      throw new BadRequestException(
        'X-Tenant-ID does not match the tenant of the API key or domain',
      );
    }

    const tenantId = derived ?? requested ?? null;
    if (tenantId === null) {
      throw new BadRequestException(
        'Tenant could not be resolved; send X-Tenant-ID, a publishable X-API-Key, or use a verified tenant domain',
      );
    }

    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, status: { select: { code: true } } },
    });
    if (!tenant) {
      // Only reachable through X-Tenant-ID: keys and domains point at real tenants.
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    const status = tenant.status.code;
    if (!OPEN_STATUSES.has(status)) {
      throw new ForbiddenException('Tenant is not active');
    }
    return {
      id: tenantId,
      name: tenant.name,
      status: status as ResolvedTenant['status'],
    };
  }

  private async fromApiKey(hints: TenantHints): Promise<bigint | null> {
    const apiKey = hints.apiKey?.trim();
    if (!apiKey) {
      return null;
    }

    const key = await this.db.apiKey.findFirst({
      where: {
        publicKey: apiKey,
        isActive: true,
        keyType: { code: PUBLISHABLE_KEY_CODE },
      },
      select: { tenantId: true, allowedOrigins: true },
    });
    if (!key) {
      throw new ForbiddenException('Invalid API key');
    }

    if (key.allowedOrigins.length > 0) {
      // Compare in browser form, so `https://Shop.com:443` equals `https://shop.com`.
      const origin = hints.origin ? normalizeOrigin(hints.origin) : null;
      const allowed = key.allowedOrigins.map(
        (o) => normalizeOrigin(o) ?? trimSlash(o),
      );
      if (!origin || !allowed.includes(origin)) {
        throw new ForbiddenException('Origin is not allowed for this API key');
      }
    }
    return key.tenantId;
  }

  private async fromDomain(hints: TenantHints): Promise<bigint | null> {
    const hostname =
      this.hostnameOf(hints.origin) ?? this.hostnameOf(hints.host);
    if (!hostname) {
      return null;
    }

    const domain = await this.db.salesDomain.findFirst({
      where: {
        domainName: { equals: hostname, mode: 'insensitive' },
        isVerified: true,
      },
      select: { tenantId: true },
    });
    return domain?.tenantId ?? null;
  }

  /** `https://a.example.com:3000` or `a.example.com:3000` -> `a.example.com`. */
  private hostnameOf(value?: string): string | null {
    const raw = value?.trim();
    if (!raw) {
      return null;
    }
    try {
      // `shop.com.` and `shop.com` are the same host.
      const host = new URL(raw.includes('://') ? raw : `http://${raw}`)
        .hostname.replace(/\.+$/, '');
      return host || null;
    } catch {
      return null;
    }
  }
}
