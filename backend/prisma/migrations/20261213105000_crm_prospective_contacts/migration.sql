BEGIN;

CREATE TYPE "CrmRelationshipStage" AS ENUM ('IDENTIFIED', 'POTENTIAL', 'NEGOTIATING', 'READY_TO_BUY', 'ACTUAL_CUSTOMER');

ALTER TABLE "crm_customers" ADD COLUMN "relationshipStage" "CrmRelationshipStage";

CREATE FUNCTION require_completed_prospective_contract_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."customerId" IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."customerId" IS NOT DISTINCT FROM OLD."customerId" THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM crm_customers
    WHERE id = NEW."customerId" AND "relationshipStage" IS NOT NULL
      AND ("activityCategory" IS NULL OR "firstName" = '' OR "lastName" = '')
    FOR SHARE
  ) THEN
    RAISE EXCEPTION 'Prospective contact profile must be completed before selecting it for a sales contract';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER sales_contract_requires_completed_prospective_customer
BEFORE INSERT OR UPDATE OF "customerId" ON sales_contracts
FOR EACH ROW EXECUTE FUNCTION require_completed_prospective_contract_customer();

COMMIT;
