-- Leave approval: its own permission, held by admins and a new HR Officer role.
-- Does nothing on an empty database (the seed creates these there). The guard
-- matters: role id 1 is reserved for the platform super admin.

INSERT INTO "permission" ("code", "description")
SELECT 'crew.leave.approve', 'Approve or reject crew leave'
WHERE EXISTS (SELECT 1 FROM "permission" WHERE "code" = 'crew.manage')
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role" ("tenant_id", "name", "is_system")
SELECT NULL, 'HR Officer', true
WHERE EXISTS (SELECT 1 FROM "role" WHERE "tenant_id" IS NULL AND "name" = 'Tenant Admin')
  AND NOT EXISTS (SELECT 1 FROM "role" WHERE "tenant_id" IS NULL AND "name" = 'HR Officer');

INSERT INTO "role_permission" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "role" r
JOIN "permission" p ON
  (r."name" IN ('Platform Super Admin', 'Tenant Admin') AND p."code" = 'crew.leave.approve')
  OR (r."name" = 'HR Officer' AND p."code" IN ('crew.read', 'crew.manage', 'crew.leave.approve'))
WHERE r."tenant_id" IS NULL
ON CONFLICT DO NOTHING;

-- HR Officer's menu: the dashboard and the crew screens.
INSERT INTO "role_features" ("role_id", "feature_id")
SELECT r."id", f."id"
FROM "role" r
JOIN "features" f ON f."route_url" = '/dashboard' OR f."route_url" LIKE '/crew-management/%'
WHERE r."tenant_id" IS NULL AND r."name" = 'HR Officer'
ON CONFLICT DO NOTHING;
