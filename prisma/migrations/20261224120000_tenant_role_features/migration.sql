-- One company's changes to a shared (system) role's features.

-- CreateTable
CREATE TABLE "tenant_role_features" (
    "tenant_id" BIGINT NOT NULL,
    "role_id" BIGINT NOT NULL,
    "feature_id" BIGINT NOT NULL,
    "is_granted" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" BIGINT,

    CONSTRAINT "tenant_role_features_pkey" PRIMARY KEY ("tenant_id","role_id","feature_id")
);

-- CreateIndex
CREATE INDEX "tenant_role_features_role_id_idx" ON "tenant_role_features"("role_id");

-- CreateIndex
CREATE INDEX "tenant_role_features_feature_id_idx" ON "tenant_role_features"("feature_id");

-- AddForeignKey
ALTER TABLE "tenant_role_features" ADD CONSTRAINT "tenant_role_features_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_role_features" ADD CONSTRAINT "tenant_role_features_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_role_features" ADD CONSTRAINT "tenant_role_features_feature_id_fkey" FOREIGN KEY ("feature_id") REFERENCES "features"("id") ON DELETE CASCADE ON UPDATE CASCADE;
