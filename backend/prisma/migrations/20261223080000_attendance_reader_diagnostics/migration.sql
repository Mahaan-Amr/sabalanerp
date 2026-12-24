-- Latest reader observations only. Older readers cannot report queue depth.
ALTER TABLE "attendance_terminals"
  ADD COLUMN "readerPendingCount" INTEGER,
  ADD COLUMN "readerClockOffsetMs" DOUBLE PRECISION,
  ADD COLUMN "readerClockMeasuredAt" TIMESTAMP(3);
