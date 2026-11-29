-- CreateIndex
CREATE INDEX "agent_tenant_id_id_idx" ON "agent"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "staff_user_tenant_id_created_at_idx" ON "staff_user"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "approval_request_tenant_id_id_idx" ON "approval_request"("tenant_id", "id");

