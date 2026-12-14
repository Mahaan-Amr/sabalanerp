ALTER TABLE "dispatch_delivery_receipts"
  ADD COLUMN "historicalConfirmationCutoff" TIMESTAMP(3),
  ADD CONSTRAINT "dispatch_delivery_historical_confirmation_provenance"
  CHECK ("historicalConfirmationCutoff" IS NULL OR
    ("status" = 'CONFIRMED' AND "confirmedBy" IS NOT NULL AND "confirmedAt" IS NOT NULL AND "confirmedAt" >= "historicalConfirmationCutoff"));

CREATE TABLE "historical_movement_buyer_confirmations" (
  "movementId" TEXT PRIMARY KEY REFERENCES "security_vehicle_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "cutoffAt" TIMESTAMP(3) NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recordedBy" TEXT NOT NULL,
  CONSTRAINT "historical_movement_confirmation_time" CHECK ("recordedAt" >= "cutoffAt")
);
