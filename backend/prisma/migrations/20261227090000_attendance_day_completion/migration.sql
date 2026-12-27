CREATE TABLE "attendance_day_completions" (
  "id" TEXT PRIMARY KEY,
  "personnelId" TEXT NOT NULL REFERENCES "personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "date" TIMESTAMP(3) NOT NULL,
  "workingDay" BOOLEAN,
  "startTime" TEXT,
  "endTime" TEXT,
  "hasRest" BOOLEAN,
  "evidenceHash" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (length(trim("reason")) BETWEEN 1 AND 2000),
  CHECK ("workingDay" IS DISTINCT FROM FALSE OR "hasRest" IS NULL),
  CHECK ("workingDay" IS NOT NULL OR "hasRest" IS NOT NULL),
  CHECK (CASE WHEN "workingDay" IS TRUE THEN
    "startTime" IS NOT NULL AND "endTime" IS NOT NULL AND "startTime" <> "endTime"
    AND "startTime" ~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$'
    AND "endTime" ~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$'
    ELSE "startTime" IS NULL AND "endTime" IS NULL END)
);
CREATE UNIQUE INDEX "attendance_day_completions_personnelId_date_key" ON "attendance_day_completions"("personnelId", "date");
CREATE INDEX "attendance_day_completions_date_idx" ON "attendance_day_completions"("date");
