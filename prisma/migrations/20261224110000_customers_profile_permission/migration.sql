-- The Customer Profiles screen was renamed to /customers-profile on some
-- databases, so the previous migration's route match missed it.
UPDATE "features" SET "permission_code" = 'customer.read'
WHERE "route_url" = '/customers-integration/customers-profile' AND "permission_code" IS NULL;
