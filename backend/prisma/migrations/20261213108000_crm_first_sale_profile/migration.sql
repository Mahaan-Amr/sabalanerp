BEGIN;

ALTER TABLE "crm_customers" ADD COLUMN "isProspectiveContact" BOOLEAN NOT NULL DEFAULT false;

-- Before manager assessments were introduced, quick intake was the only source of this stage.
UPDATE "crm_customers" SET "isProspectiveContact" = true
WHERE "relationshipStage" IS NOT NULL;

CREATE OR REPLACE FUNCTION require_completed_prospective_contract_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."customerId" IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."customerId" IS NOT DISTINCT FROM OLD."customerId" THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM crm_customers
    WHERE id = NEW."customerId" AND "isProspectiveContact"
      AND ("activityCategory" IS NULL OR btrim("firstName") = '' OR btrim("lastName") = '')
    FOR SHARE
  ) THEN
    RAISE EXCEPTION 'Prospective contact profile must be completed before selecting it for a sales contract';
  END IF;
  RETURN NEW;
END $$;

CREATE INDEX "sales_contracts_customerId_idx" ON "sales_contracts" ("customerId");

COMMIT;
