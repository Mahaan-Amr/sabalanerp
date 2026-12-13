BEGIN;

ALTER TABLE "dispatch_delivery_receipts"
  ADD COLUMN "confirmationPhone" TEXT,
  ADD COLUMN "deliveryGeneration" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "confirmedAt" TIMESTAMP(3),
  ADD COLUMN "confirmedBy" TEXT,
  ADD CONSTRAINT "dispatch_delivery_receipts_generation_check" CHECK ("deliveryGeneration" >= 0);

CREATE TABLE "dispatch_delivery_code_deliveries" (
  "receiptId" TEXT NOT NULL,
  "generation" INTEGER NOT NULL,
  "outcomeVersion" INTEGER NOT NULL,
  "phoneNumber" TEXT,
  "codeSeed" TEXT,
  "codeDigest" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" "DispatchBuyerSmsStatus" NOT NULL,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL,
  "lastAttemptAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "providerMessageId" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dispatch_delivery_code_deliveries_pkey" PRIMARY KEY ("receiptId", "generation"),
  CONSTRAINT "dispatch_delivery_code_deliveries_receiptId_fkey"
    FOREIGN KEY ("receiptId") REFERENCES "dispatch_delivery_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "dispatch_delivery_code_deliveries_evidence_check"
    CHECK ("generation" >= 1 AND "outcomeVersion" >= 0 AND "attemptCount" >= 0 AND "expiresAt" > "createdAt"
      AND ("codeSeed" IS NULL) = ("codeDigest" IS NULL)
      AND ("codeDigest" IS NULL OR "phoneNumber" IS NOT NULL))
);

CREATE UNIQUE INDEX "dispatch_delivery_code_deliveries_codeDigest_key" ON "dispatch_delivery_code_deliveries"("codeDigest");
CREATE INDEX "dispatch_delivery_code_deliveries_status_availableAt_idx" ON "dispatch_delivery_code_deliveries"("status", "availableAt");

CREATE TABLE "dispatch_delivery_code_attempt_limits" (
  "key" TEXT NOT NULL,
  "bucketStart" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL,
  CONSTRAINT "dispatch_delivery_code_attempt_limits_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "dispatch_delivery_code_attempt_limits_attempts_check" CHECK ("attempts" >= 1)
);

CREATE INDEX "dispatch_delivery_code_attempt_limits_bucketStart_idx" ON "dispatch_delivery_code_attempt_limits"("bucketStart");

COMMIT;
