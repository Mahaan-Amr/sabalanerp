BEGIN;
ALTER TABLE "guard_driver_queue_turns" ADD COLUMN "addingLoading" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "visitVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "logistics_loadings" ADD COLUMN "visitTurnId" TEXT REFERENCES "guard_driver_queue_turns"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN "deliveryOrder" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "logistics_loadings_visitTurnId_idx" ON "logistics_loadings"("visitTurnId");
ALTER TABLE "dispatch_pickup_verifications" ADD COLUMN "visitEvidence" JSONB;
ALTER TABLE "dispatch_confirmation_sessions" ADD COLUMN "visitEvidence" JSONB;
-- Keep one immutable exit allocation per waybill and one physical departure time per admission.
CREATE INDEX "guard_physical_exits_queueTurnId_idx" ON "guard_physical_exits"("queueTurnId");
CREATE INDEX "manual_outage_exits_queueTurnId_idx" ON "manual_outage_exits"("queueTurnId");
DROP INDEX "guard_physical_exits_queueTurnId_key";
ALTER TABLE "manual_outage_exits" DROP CONSTRAINT "manual_outage_exits_queueTurnId_key";
CREATE UNIQUE INDEX sales_dispatch_invoices_active_loading_trip ON sales_dispatch_invoices ("loadingId", "queueTurnId")
  WHERE "voidedAt" IS NULL AND "queueTurnId" IS NOT NULL;
DROP INDEX sales_dispatch_invoices_active_trip;
ALTER TABLE "dispatch_exit_authorizations" ADD COLUMN "guardDiscrepancy" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
