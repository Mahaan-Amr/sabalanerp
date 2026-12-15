CREATE TABLE "accounting_dispatch_continuity" (
  "id" TEXT PRIMARY KEY CHECK ("id" = 'company'),
  "activatedAt" TIMESTAMP(3),
  "revision" INTEGER NOT NULL DEFAULT 0,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

INSERT INTO "accounting_dispatch_continuity" ("id", "updatedAt") VALUES ('company', CURRENT_TIMESTAMP);

ALTER TABLE "dispatch_confirmation_sessions" ADD COLUMN "continuityRevision" INTEGER;

ALTER TABLE "sales_contracts"
  ADD COLUMN "commercialExpiryPausedAt" TIMESTAMP(3),
  ADD COLUMN "commercialExpiryPausedDeadline" TIMESTAMP(3),
  ADD CONSTRAINT "sales_contract_expiry_pause_consistent" CHECK (
    ("commercialExpiryPausedAt" IS NULL AND "commercialExpiryPausedDeadline" IS NULL)
    OR ("commercialExpiryPausedAt" IS NOT NULL AND "commercialExpiryPausedDeadline" IS NOT NULL
        AND "commercialExpiresAt" IS NULL AND "commercialExpiryPausedDeadline" > "commercialExpiryPausedAt")
  );

CREATE FUNCTION suspend_new_financial_registration_deadline() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  active_at TIMESTAMP(3);
  pause_at TIMESTAMP(3);
BEGIN
  IF NEW."commercialExpiresAt" IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."commercialExpiresAt" IS NOT DISTINCT FROM OLD."commercialExpiresAt" THEN
    RETURN NEW;
  END IF;

  SELECT "activatedAt" INTO active_at FROM "accounting_dispatch_continuity" WHERE "id" = 'company';
  IF active_at IS NOT NULL AND NEW."firstFinancialRecordAt" IS NULL AND NEW."commercialFlowVersion" IN (1, 2) THEN
    pause_at := GREATEST(active_at, (clock_timestamp() AT TIME ZONE 'UTC')::TIMESTAMP(3));
    IF NEW."commercialExpiresAt" > pause_at THEN
      NEW."commercialExpiryPausedAt" := pause_at;
      NEW."commercialExpiryPausedDeadline" := NEW."commercialExpiresAt";
      NEW."commercialExpiresAt" := NULL;
      RETURN NEW;
    END IF;
  END IF;
  NEW."commercialExpiryPausedAt" := NULL;
  NEW."commercialExpiryPausedDeadline" := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER suspend_new_financial_registration_deadline
BEFORE INSERT OR UPDATE OF "commercialExpiresAt" ON "sales_contracts"
FOR EACH ROW EXECUTE FUNCTION suspend_new_financial_registration_deadline();
