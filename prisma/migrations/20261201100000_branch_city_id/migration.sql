-- branch.city (free-text name) -> branch.city_id (FK to a CITY location)

-- AddColumn
ALTER TABLE "branch" ADD COLUMN "city_id" BIGINT;

-- Backfill: match existing city names to CITY locations (case-insensitive).
-- Names with no matching location are left NULL.
UPDATE "branch" AS b
SET "city_id" = l."id"
FROM "location" AS l
JOIN "lookup_dtl" AS ld ON ld."id" = l."location_type_id"
JOIN "lookup_mst" AS lm ON lm."id" = ld."lookup_mst_id"
WHERE lm."code" = 'LOCATION_TYPE'
  AND ld."code" = 'CITY'
  AND b."city" IS NOT NULL
  AND lower(trim(b."city")) = lower(l."name");

-- DropColumn
ALTER TABLE "branch" DROP COLUMN "city";

-- CreateIndex
CREATE INDEX "branch_city_id_idx" ON "branch"("city_id");

-- AddForeignKey
ALTER TABLE "branch" ADD CONSTRAINT "branch_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "location"("id") ON DELETE SET NULL ON UPDATE CASCADE;
