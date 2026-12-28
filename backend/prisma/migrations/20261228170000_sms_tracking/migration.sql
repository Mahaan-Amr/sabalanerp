-- One immutable cutover. No backfill, queue updates, status resets or provider calls.
CREATE TABLE "sms_tracking_activation" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "effectiveAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE "sms_delivery_records" (
  "id" TEXT PRIMARY KEY,
  "templateId" INTEGER NOT NULL,
  "recipientSuffix" TEXT NOT NULL CHECK ("recipientSuffix" ~ '^[0-9]{0,4}$'),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "state" TEXT NOT NULL CHECK ("state" IN ('SUBMITTING','ACCEPTED','REJECTED','UNKNOWN','DELIVERED','UNDELIVERED')),
  "providerMessageId" TEXT,
  "failure" TEXT,
  "deliveryCode" INTEGER,
  "deliveredAt" TIMESTAMPTZ(3),
  "lastCheckedAt" TIMESTAMPTZ(3),
  "nextCheckAt" TIMESTAMPTZ(3)
);
CREATE UNIQUE INDEX "sms_delivery_records_providerMessageId_key" ON "sms_delivery_records" ("providerMessageId");
CREATE INDEX "sms_delivery_records_state_nextCheckAt_idx" ON "sms_delivery_records" ("state", "nextCheckAt");
CREATE INDEX "sms_delivery_records_createdAt_idx" ON "sms_delivery_records" ("createdAt");
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    REVOKE ALL ON sms_tracking_activation, sms_delivery_records FROM sabalan_application_runtime;
    GRANT SELECT ON sms_tracking_activation TO sabalan_application_runtime;
    GRANT SELECT, INSERT, UPDATE ON sms_delivery_records TO sabalan_application_runtime;
  END IF;
END $$;
INSERT INTO sms_tracking_activation VALUES (1, clock_timestamp());
