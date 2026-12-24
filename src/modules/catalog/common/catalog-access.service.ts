import {
  BadRequestException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';

/** Permissions guarding the Cluster D endpoints (see the role seed). */
export const CATALOG_READ = 'catalog.read';
export const CATALOG_MANAGE = 'catalog.manage';
export const FARE_MANAGE = 'fare.manage';
export const LAYOUT_PUBLISH = 'layout.publish';

/** Cross-entity checks shared by the catalog services. */
@Injectable()
export class CatalogAccessService {
  constructor(private readonly db: DatabaseService) {}

  /** Restricts a query to one tenant; a super admin with no tenant sees all. */
  tenantFilter(tenantId: bigint | undefined): { tenantId?: bigint } {
    return tenantId === undefined ? {} : { tenantId };
  }

  /** The product type must exist, be active and be enabled for the tenant. */
  async assertProductType(
    productTypeId: bigint,
    tenantId: bigint | null,
    options: { requireTenantEnabled?: boolean } = {},
  ): Promise<void> {
    const { requireTenantEnabled = true } = options;
    const pt = await this.db.productType.findUnique({
      where: { id: productTypeId },
      select: { isActive: true },
    });
    if (!pt) {
      throw new BadRequestException(
        `Invalid product_type_id: ${productTypeId}`,
      );
    }
    if (!pt.isActive) {
      throw new UnprocessableEntityException('Product type is not active');
    }
    if (tenantId !== null && requireTenantEnabled) {
      const enabled = await this.db.tenantProductType.findUnique({
        where: { tenantId_productTypeId: { tenantId, productTypeId } },
        select: { isActive: true },
      });
      if (!enabled?.isActive) {
        throw new UnprocessableEntityException(
          'Product type is not enabled for this tenant',
        );
      }
    }
  }

  /**
   * The offering must be usable by the tenant (its own, or a platform preset),
   * active, and of `productTypeId` when given.
   */
  async assertOffering(
    offeringId: bigint,
    tenantId: bigint,
    productTypeId?: bigint,
  ): Promise<{ id: bigint; productTypeId: bigint }> {
    const offering = await this.db.offering.findFirst({
      where: { id: offeringId, OR: [{ tenantId }, { tenantId: null }] },
      select: { id: true, productTypeId: true, isActive: true },
    });
    if (!offering) {
      throw new BadRequestException(`Invalid offering_id: ${offeringId}`);
    }
    if (!offering.isActive) {
      throw new UnprocessableEntityException('Offering is not active');
    }
    if (
      productTypeId !== undefined &&
      offering.productTypeId !== productTypeId
    ) {
      throw new UnprocessableEntityException(
        'Offering belongs to a different product type',
      );
    }
    return offering;
  }

  /** Serialises concurrent writers of the same natural key inside `tx`. */
  async lock(tx: Prisma.TransactionClient, key: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  /** Whether the tenant's plan includes four-eyes approval. */
  async makerCheckerEnabled(tenantId: bigint): Promise<boolean> {
    const row = await this.db.planFeature.findFirst({
      where: {
        isEnabled: true,
        feature: { featureKey: 'MAKER_CHECKER' },
        plan: { tenants: { some: { id: tenantId } } },
      },
      select: { planId: true },
    });
    return row !== null;
  }
}

/** Nullable BigInt id to the number the API exposes. */
export function idOrNull(id: bigint | null): number | null {
  return id === null ? null : Number(id);
}

/** `Time` column value (1970-01-01T..Z) to `HH:mm:ss`. */
export function formatTime(value: Date | null): string | null {
  return value ? value.toISOString().slice(11, 19) : null;
}

/** `Date` column value to `YYYY-MM-DD`. */
export function formatDate(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}
