-- LAYOUT_STATUS.REJECTED: a layout template whose publish request was rejected.
-- No-op on an empty database; the seed creates the value there.
INSERT INTO "lookup_dtl" ("lookup_mst_id", "code", "label", "sort_order", "is_system", "is_active", "created_at", "updated_at")
SELECT m."id", 'REJECTED', 'Rejected', 25, true, true, now(), now()
FROM "lookup_mst" m
WHERE m."code" = 'LAYOUT_STATUS'
  AND NOT EXISTS (SELECT 1 FROM "lookup_dtl" d WHERE d."lookup_mst_id" = m."id" AND d."code" = 'REJECTED');

-- Backfill: DRAFT templates whose latest publish request was already rejected.
UPDATE "layout_template" l
SET "status_id" = r."id"
FROM "lookup_dtl" r
JOIN "lookup_mst" rm ON rm."id" = r."lookup_mst_id" AND rm."code" = 'LAYOUT_STATUS'
WHERE r."code" = 'REJECTED'
  AND l."status_id" IN (SELECT d."id" FROM "lookup_dtl" d WHERE d."lookup_mst_id" = rm."id" AND d."code" = 'DRAFT')
  AND (
    SELECT s."code"
    FROM "approval_request" a
    JOIN "lookup_dtl" x ON x."id" = a."action_type_id"
    JOIN "lookup_dtl" s ON s."id" = a."status_id"
    WHERE x."code" = 'LAYOUT_PUBLISH'
      AND a."tenant_id" = l."tenant_id"
      AND a."payload" ->> 'layout_id' = l."id"::text
    ORDER BY a."id" DESC
    LIMIT 1
  ) = 'REJECTED';
