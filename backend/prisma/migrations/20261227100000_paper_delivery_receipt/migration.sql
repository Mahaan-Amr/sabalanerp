ALTER TABLE "dispatch_delivery_receipts"
  ADD COLUMN "paperConfirmed" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "dispatch_delivery_paper_confirmation_evidence"
  CHECK (NOT "paperConfirmed" OR
    ("status" = 'CONFIRMED' AND "confirmedBy" IS NOT NULL AND "confirmedAt" IS NOT NULL
      AND "historicalConfirmationCutoff" IS NULL));
