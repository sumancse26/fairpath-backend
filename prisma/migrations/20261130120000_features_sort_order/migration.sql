-- DropIndex
DROP INDEX "features_parent_idx";

-- AlterTable
ALTER TABLE "features" ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "features_parent_sort_order_idx" ON "features"("parent", "sort_order");
