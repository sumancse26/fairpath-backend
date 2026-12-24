-- Per-user feature grants, and the permission each menu screen carries.

-- AlterTable
ALTER TABLE "features" ADD COLUMN "permission_code" VARCHAR(100);

-- CreateTable
CREATE TABLE "user_features" (
    "staff_user_id" BIGINT NOT NULL,
    "feature_id" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" BIGINT,

    CONSTRAINT "user_features_pkey" PRIMARY KEY ("staff_user_id","feature_id")
);

-- CreateIndex
CREATE INDEX "user_features_feature_id_idx" ON "user_features"("feature_id");

-- AddForeignKey
ALTER TABLE "user_features" ADD CONSTRAINT "user_features_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "staff_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_features" ADD CONSTRAINT "user_features_feature_id_fkey" FOREIGN KEY ("feature_id") REFERENCES "features"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Permission carried by each seeded screen (mirrors FEATURE_TREE in seed.ts).
UPDATE "features" AS f SET "permission_code" = m.code
FROM (VALUES
  ('/tenancy-access/tenants', 'platform.tenant.manage'),
  ('/tenancy-access/branches', 'branch.manage'),
  ('/tenancy-access/agents', 'agent.manage'),
  ('/tenancy-access/plans', 'platform.plan.manage'),
  ('/tenancy-access/staff-users', 'staff.manage'),
  ('/tenancy-access/approval-requests', 'approval.request'),
  ('/tenancy-access/audit-logs', 'audit.read'),
  ('/customers-integration/customers', 'customer.read'),
  ('/customers-integration/saved-travelers', 'customer.read'),
  ('/customers-integration/api-keys', 'apikey.manage'),
  ('/customers-integration/webhooks', 'webhook.manage'),
  ('/registries-rules/product-types', 'platform.config.manage'),
  ('/registries-rules/lookup-types', 'platform.config.manage'),
  ('/registries-rules/attribute-definitions', 'platform.config.manage'),
  ('/registries-rules/rules', 'rule.manage'),
  ('/registries-rules/currencies', 'platform.config.manage'),
  ('/registries-rules/exchange-rates', 'platform.config.manage'),
  ('/catalog/locations', 'catalog.read'),
  ('/catalog/offerings', 'catalog.read'),
  ('/catalog/layout-templates', 'catalog.read'),
  ('/catalog/resources', 'catalog.read'),
  ('/catalog/service-lines', 'catalog.read'),
  ('/catalog/schedules', 'catalog.read'),
  ('/catalog/fare-rules', 'fare.manage'),
  ('/catalog/ancillaries', 'catalog.read'),
  ('/operations-allocation/trips', 'trip.read'),
  ('/operations-allocation/seatmap', 'trip.read'),
  ('/operations-allocation/swap-resource', 'trip.change'),
  ('/operations-allocation/holds', 'hold.create'),
  ('/operations-allocation/allocation', 'allocation.manage'),
  ('/booking-money/bookings', 'booking.read'),
  ('/booking-money/cancellations', 'booking.cancel'),
  ('/booking-money/payments', 'payment.read'),
  ('/booking-money/tickets', 'booking.board'),
  ('/booking-money/settlements', 'settlement.manage'),
  ('/supplier-integration/supplier-connections', 'supplier.manage'),
  ('/supplier-integration/external-mappings', 'supplier.manage'),
  ('/crew-management/crew-members', 'crew.read'),
  ('/crew-management/documents', 'crew.read'),
  ('/crew-management/leaves', 'crew.read'),
  ('/crew-management/trip-crew', 'crew.read')
) AS m(route, code)
WHERE f."route_url" = m.route;

-- The Feature Access screen, next to Staff Users, for roles that hold role.manage.
INSERT INTO "features" ("feature_name", "module_name", "route_url", "permission_code", "parent", "sort_order", "status")
SELECT 'Feature Access', 'tenancy-access', '/tenancy-access/feature-access', 'role.manage', p."id", 80, 1
FROM "features" p
WHERE p."parent" IS NULL AND p."module_name" = 'tenancy-access'
  AND NOT EXISTS (SELECT 1 FROM "features" WHERE "route_url" = '/tenancy-access/feature-access')
LIMIT 1;

INSERT INTO "role_features" ("role_id", "feature_id")
SELECT rp."role_id", f."id"
FROM "role_permission" rp
JOIN "permission" p ON p."id" = rp."permission_id" AND p."code" = 'role.manage'
CROSS JOIN "features" f
WHERE f."route_url" = '/tenancy-access/feature-access'
ON CONFLICT DO NOTHING;
