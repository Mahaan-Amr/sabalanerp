BEGIN;

ALTER TABLE "crm_customers" ADD COLUMN "isProspectiveContact" BOOLEAN NOT NULL DEFAULT false;

-- Preserve the first-sale profile requirement for existing ordinary prospective contacts.
UPDATE "crm_customers" AS customer SET "isProspectiveContact" = true
WHERE customer."relationshipStage" IS NOT NULL
  AND customer."partnerOwnerProfileId" IS NULL
  AND customer."cardDeletedAt" IS NULL
  AND EXISTS (SELECT 1 FROM "crm_customer_cards" AS card WHERE card."customerId" = customer.id);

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
