-- Merges the plan-capability catalog (`feature`) into the new `features`
-- table, which also holds the navigation menu tree, and repoints
-- plan_feature at it by id. Existing plan_feature rows are carried over.

-- CreateTable
CREATE TABLE "features" (
    "id" BIGSERIAL NOT NULL,
    "feature_key" VARCHAR(50),
    "feature_name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "module_name" VARCHAR(100),
    "route_url" VARCHAR(500),
    "status" SMALLINT DEFAULT 1,
    "created_at" TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP,
    "created_by" BIGINT,
    "updated_at" TIMESTAMP(6),
    "updated_by" BIGINT,
    "parent" BIGINT,
    "feature_icon" TEXT,

    CONSTRAINT "features_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_features" (
    "role_id" BIGINT NOT NULL,
    "feature_id" BIGINT NOT NULL,
    "created_at" TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_features_pkey" PRIMARY KEY ("role_id","feature_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "features_feature_key_key" ON "features"("feature_key");

-- CreateIndex
CREATE INDEX "features_parent_idx" ON "features"("parent");

-- CreateIndex
CREATE INDEX "features_status_idx" ON "features"("status");

-- CreateIndex
CREATE INDEX "role_features_feature_id_idx" ON "role_features"("feature_id");

-- Copy every capability key, from the catalog and from plan_feature (which
-- had no FK, so it may name keys the catalog lacks). Rows start inactive
-- (status 0) so they stay out of the menu until the seed places them in the
-- tree with a route; plan checks do not depend on status.
INSERT INTO "features" ("feature_key", "feature_name", "description", "status")
SELECT k."key",
       initcap(replace(lower(k."key"), '_', ' ')),
       f."description",
       0
FROM (
    SELECT "key" FROM "feature"
    UNION
    SELECT "feature_key" FROM "plan_feature"
) k
LEFT JOIN "feature" f ON f."key" = k."key";

-- Repoint plan_feature from feature_key to feature_id
ALTER TABLE "plan_feature" ADD COLUMN "feature_id" BIGINT;

UPDATE "plan_feature" pf
SET "feature_id" = f."id"
FROM "features" f
WHERE f."feature_key" = pf."feature_key";

ALTER TABLE "plan_feature" ALTER COLUMN "feature_id" SET NOT NULL,
DROP CONSTRAINT "plan_feature_pkey",
DROP COLUMN "feature_key",
ADD CONSTRAINT "plan_feature_pkey" PRIMARY KEY ("plan_id", "feature_id");

-- CreateIndex
CREATE INDEX "plan_feature_feature_id_idx" ON "plan_feature"("feature_id");

-- DropTable
DROP TABLE "feature";

-- AddForeignKey
ALTER TABLE "plan_feature" ADD CONSTRAINT "plan_feature_feature_id_fkey" FOREIGN KEY ("feature_id") REFERENCES "features"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "features" ADD CONSTRAINT "features_parent_fkey" FOREIGN KEY ("parent") REFERENCES "features"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "features" ADD CONSTRAINT "features_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "features" ADD CONSTRAINT "features_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_features" ADD CONSTRAINT "role_features_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_features" ADD CONSTRAINT "role_features_feature_id_fkey" FOREIGN KEY ("feature_id") REFERENCES "features"("id") ON DELETE CASCADE ON UPDATE CASCADE;
