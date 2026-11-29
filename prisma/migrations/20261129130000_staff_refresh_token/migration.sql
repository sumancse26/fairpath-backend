
-- CreateTable
CREATE TABLE "staff_refresh_token" (
    "id" VARCHAR(64) NOT NULL,
    "family_id" VARCHAR(64) NOT NULL,
    "staff_user_id" BIGINT NOT NULL,
    "claims" JSONB,
    "used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "family_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "staff_refresh_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_token_family_revocation" (
    "family_id" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_token_family_revocation_pkey" PRIMARY KEY ("family_id")
);

-- CreateIndex
CREATE INDEX "staff_refresh_token_family_id_idx" ON "staff_refresh_token"("family_id");

-- CreateIndex
CREATE INDEX "staff_refresh_token_staff_user_id_idx" ON "staff_refresh_token"("staff_user_id");

-- CreateIndex
CREATE INDEX "staff_refresh_token_family_expires_at_idx" ON "staff_refresh_token"("family_expires_at");

-- CreateIndex
CREATE INDEX "refresh_token_family_revocation_expires_at_idx" ON "refresh_token_family_revocation"("expires_at");

-- AddForeignKey
ALTER TABLE "staff_refresh_token" ADD CONSTRAINT "staff_refresh_token_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "staff_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
