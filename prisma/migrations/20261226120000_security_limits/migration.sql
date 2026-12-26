ALTER TABLE "promo" ADD COLUMN "max_redemptions" INTEGER;
CREATE INDEX "customer_session_token_hash_idx" ON "customer_session"("token_hash");
