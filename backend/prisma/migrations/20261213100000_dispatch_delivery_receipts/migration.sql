BEGIN;

CREATE TYPE "DispatchDeliveryReceiptStatus" AS ENUM ('PENDING', 'CONFIRMED', 'RETURNED');

CREATE TABLE "dispatch_delivery_receipts" (
    "id" TEXT NOT NULL,
    "physicalExitId" TEXT,
    "manualOutageExitId" TEXT,
    "status" "DispatchDeliveryReceiptStatus" NOT NULL DEFAULT 'PENDING',
    "outcomeVersion" INTEGER NOT NULL DEFAULT 0,
    "admissionOverrideAt" TIMESTAMP(3),
    "admissionOverrideBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dispatch_delivery_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dispatch_delivery_receipts_outcome_version_check" CHECK ("outcomeVersion" >= 0),
    CONSTRAINT "dispatch_delivery_receipts_one_exit_check"
        CHECK (num_nonnulls("physicalExitId", "manualOutageExitId") = 1),
    CONSTRAINT "dispatch_delivery_receipts_override_evidence_check"
        CHECK (("admissionOverrideAt" IS NULL) = ("admissionOverrideBy" IS NULL)),
    CONSTRAINT "dispatch_delivery_receipts_physicalExitId_fkey"
        FOREIGN KEY ("physicalExitId") REFERENCES "guard_physical_exits"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "dispatch_delivery_receipts_manualOutageExitId_fkey"
        FOREIGN KEY ("manualOutageExitId") REFERENCES "manual_outage_exits"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "dispatch_delivery_receipts_physicalExitId_key" ON "dispatch_delivery_receipts"("physicalExitId");
CREATE UNIQUE INDEX "dispatch_delivery_receipts_manualOutageExitId_key" ON "dispatch_delivery_receipts"("manualOutageExitId");
CREATE INDEX "manual_outage_exits_status_actualOccurredAt_idx" ON "manual_outage_exits"("status", "actualOccurredAt");

COMMIT;
