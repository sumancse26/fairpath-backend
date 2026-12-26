ALTER TABLE "payment"
  ADD COLUMN "gateway_ref" VARCHAR(100),
  ADD COLUMN "return_url" VARCHAR(500),
  ADD COLUMN "claimed_at" TIMESTAMPTZ(6),
  ADD COLUMN "next_check_at" TIMESTAMPTZ(6),
  ADD COLUMN "check_attempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "refund"
  ADD COLUMN "sent_at" TIMESTAMPTZ(6),
  ADD COLUMN "gateway_refund_ref" VARCHAR(100);

CREATE INDEX "payment_next_check_at_idx" ON "payment"("next_check_at");

CREATE INDEX "payment_gateway_txn_id_idx" ON "payment"("gateway_txn_id");

CREATE TABLE "gateway_token" (
  "gateway" VARCHAR(30) NOT NULL,
  "payload" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "gateway_token_pkey" PRIMARY KEY ("gateway")
);
