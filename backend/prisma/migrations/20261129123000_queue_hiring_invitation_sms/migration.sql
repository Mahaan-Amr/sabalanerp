ALTER TABLE "hr_candidate_sms_attempts"
  ADD COLUMN "dispatchQueuedAt" TIMESTAMP(3),
  ADD COLUMN "dispatchStartedAt" TIMESTAMP(3);

CREATE INDEX "hr_candidate_sms_attempts_queued_idx"
  ON "hr_candidate_sms_attempts"("dispatchQueuedAt", "id")
  WHERE "dispatchQueuedAt" IS NOT NULL;
