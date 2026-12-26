ALTER TABLE "staff_user" ADD COLUMN "sessions_valid_from" TIMESTAMP(3);
ALTER TABLE "staff_user" ADD COLUMN "mfa_last_step" BIGINT;
