import type { Prisma } from '../../../generated/prisma/client.js';
import type { DatabaseService } from '../../../database/database.service.js';

/** features.status value of a feature that is in use. */
export const FEATURE_STATUS_ACTIVE = 1;

/** Whose access is being checked. */
export interface AccessSubject {
  userId: string | bigint;
  roleId: string | bigint | null;
  tenantId: string | bigint | null;
}

/** Active, and not switched off by the tenant's plan. */
export function availableFeatureWhere(
  tenantId: AccessSubject['tenantId'],
): Prisma.FeaturesWhereInput {
  const where: Prisma.FeaturesWhereInput = { status: FEATURE_STATUS_ACTIVE };
  // Only an explicit "off" in the tenant's plan hides a feature; features
  // the plan matrix does not mention are not plan-gated.
  if (tenantId) {
    where.NOT = {
      planFeatures: {
        some: {
          isEnabled: false,
          plan: { tenants: { some: { id: BigInt(tenantId) } } },
        },
      },
    };
  }
  return where;
}

/**
 * Granted to the subject directly, or to their role. The role part is the
 * shared grants with the subject's company changes applied on top.
 */
export function grantedFeatureWhere({
  userId,
  roleId,
  tenantId,
}: AccessSubject): Prisma.FeaturesWhereInput {
  const direct: Prisma.FeaturesWhereInput = {
    userFeatures: { some: { staffUserId: BigInt(userId) } },
  };
  if (!roleId) return direct;

  const shared: Prisma.FeaturesWhereInput = {
    roleFeatures: { some: { roleId: BigInt(roleId) } },
  };
  if (!tenantId) return { OR: [shared, direct] };

  const override = { tenantId: BigInt(tenantId), roleId: BigInt(roleId) };
  return {
    OR: [
      {
        ...shared,
        tenantRoleFeatures: { none: { ...override, isGranted: false } },
      },
      { tenantRoleFeatures: { some: { ...override, isGranted: true } } },
      direct,
    ],
  };
}

/** A role's feature ids as one company sees them. */
export function applyOverrides(
  shared: bigint[],
  overrides: { featureId: bigint; isGranted: boolean }[],
): bigint[] {
  const ids = new Set(shared);
  for (const { featureId, isGranted } of overrides) {
    if (isGranted) ids.add(featureId);
    else ids.delete(featureId);
  }
  return [...ids];
}

/** Whether the company took away a screen carrying `code` from the role. */
async function isRevokedForTenant(
  db: DatabaseService,
  { roleId, tenantId }: AccessSubject,
  code: string,
): Promise<boolean> {
  if (!roleId || !tenantId) return false;
  const revoked = await db.tenantRoleFeatures.findFirst({
    where: {
      tenantId: BigInt(tenantId),
      roleId: BigInt(roleId),
      isGranted: false,
      feature: { permissionCode: code },
    },
    select: { featureId: true },
  });
  return revoked !== null;
}

/**
 * Whether a non-super-admin holds `code`: on their role, or through a feature
 * granted to them or their role whose screen carries that permission. A role
 * permission does not count once their company has taken away a screen that
 * carries it, unless another of their screens still does.
 */
export async function hasPermission(
  db: DatabaseService,
  subject: AccessSubject,
  code: string,
): Promise<boolean> {
  if (subject.roleId) {
    const onRole = await db.rolePermission.findFirst({
      where: { roleId: BigInt(subject.roleId), permission: { code } },
      select: { roleId: true },
    });
    if (onRole && !(await isRevokedForTenant(db, subject, code))) return true;
  }
  const viaFeature = await db.features.findFirst({
    where: {
      AND: [
        availableFeatureWhere(subject.tenantId),
        grantedFeatureWhere(subject),
        { permissionCode: code },
        // A plan can switch off a whole module, not just one screen.
        {
          OR: [
            { parent: null },
            {
              parentFeature: { is: availableFeatureWhere(subject.tenantId) },
            },
          ],
        },
      ],
    },
    select: { id: true },
  });
  return viaFeature !== null;
}
