CREATE TABLE accounting_customer_advance_movements (
  id text PRIMARY KEY,
  "profileId" text NOT NULL REFERENCES accounting_customer_profiles(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "contractId" text NOT NULL,
  "partnerRecordId" text REFERENCES sabalan_to_partner_sale_records(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "ordinaryContractId" text REFERENCES sales_contracts(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "receiptId" text REFERENCES accounting_treasury_transactions(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "creditItemId" text REFERENCES accounting_customer_open_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "originId" text REFERENCES accounting_customer_advance_movements(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  kind text NOT NULL,
  "commandKey" text NOT NULL,
  "actorId" text NOT NULL,
  reason text NOT NULL,
  "deltaRials" decimal(20,0) NOT NULL,
  "reservedDeltaRials" decimal(20,0) NOT NULL DEFAULT 0,
  "occurredAt" timestamp(3) NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (num_nonnulls("ordinaryContractId","partnerRecordId") = 1),
  CHECK ("contractId" = COALESCE("ordinaryContractId","partnerRecordId")),
  CHECK (num_nonnulls("receiptId","creditItemId") = 1),
  CHECK ("deltaRials" <> 0 OR "reservedDeltaRials" <> 0),
  CHECK (kind <> 'DESIGNATE' OR ("originId" IS NULL AND "deltaRials" > 0 AND "reservedDeltaRials" = 0))
);
CREATE INDEX "accounting_customer_advance_movements_profileId_occurredAt_idx"
  ON accounting_customer_advance_movements ("profileId", "occurredAt");
CREATE INDEX "accounting_customer_advance_movements_receiptId_idx" ON accounting_customer_advance_movements ("receiptId");
CREATE INDEX "accounting_customer_advance_movements_creditItemId_idx" ON accounting_customer_advance_movements ("creditItemId");
CREATE INDEX "accounting_customer_advance_movements_contractId_idx" ON accounting_customer_advance_movements ("contractId");
CREATE INDEX "accounting_customer_advance_movements_originId_idx" ON accounting_customer_advance_movements ("originId");
CREATE INDEX "accounting_customer_advance_movements_commandKey_idx" ON accounting_customer_advance_movements ("commandKey");

-- The CRM end customer's Partner document can never represent the internal buyer.
CREATE FUNCTION bind_customer_advance_owner() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  owner_kind text;
  owner_id text;
BEGIN
  SELECT "partySourceKind", "partySourceId" INTO owner_kind, owner_id
    FROM accounting_customer_profiles WHERE id = NEW."profileId";
  IF owner_kind = 'CUSTOMER' AND EXISTS (
    SELECT 1 FROM sales_contracts c WHERE c.id = NEW."contractId" AND c."customerId" = owner_id
      AND c."partnerKind" IS NULL AND c."partnerCaseId" IS NULL
  ) THEN
    NEW."ordinaryContractId" := NEW."contractId";
  ELSIF owner_kind = 'PARTNER' AND EXISTS (
    SELECT 1 FROM sabalan_to_partner_sale_records r WHERE r.id = NEW."contractId" AND r."commercialAccountId" = owner_id
  ) THEN
    NEW."partnerRecordId" := NEW."contractId";
  ELSE
    RAISE EXCEPTION 'ADVANCE_OWNER_MISMATCH';
  END IF;
  IF NEW."originId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM accounting_customer_advance_movements m WHERE m.id = NEW."originId"
      AND m."receiptId" IS NOT DISTINCT FROM NEW."receiptId"
      AND m."creditItemId" IS NOT DISTINCT FROM NEW."creditItemId"
  ) THEN RAISE EXCEPTION 'ADVANCE_ORIGIN_MISMATCH'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bind_customer_advance_owner BEFORE INSERT ON accounting_customer_advance_movements
  FOR EACH ROW EXECUTE FUNCTION bind_customer_advance_owner();

CREATE FUNCTION verify_customer_advance_designation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM accounting_customer_allocation_intents i,
      LATERAL jsonb_array_elements(i.command->'designations') d
    WHERE i."idempotencyKey" = NEW."commandKey" AND i.state = 'COMMITTED'
      AND i."ownerId" = NEW."actorId" AND i."profileId" = NEW."profileId"
      AND i.result->'movementIds' @> to_jsonb(NEW.id)
      AND d->>'contractId' = NEW."contractId"
      AND d->>'receiptId' IS NOT DISTINCT FROM NEW."receiptId"
      AND d->>'creditItemId' IS NOT DISTINCT FROM NEW."creditItemId"
      AND d->>'amountRials' = NEW."deltaRials"::text
      AND jsonb_array_length(i.command->'designations') = (
        SELECT count(*) FROM accounting_customer_advance_movements m
        WHERE m."commandKey" = NEW."commandKey" AND m.kind = 'DESIGNATE'
      )
  ) THEN RAISE EXCEPTION 'ADVANCE_PLAN_MISMATCH'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_customer_advance_designation AFTER INSERT ON accounting_customer_advance_movements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'DESIGNATE') EXECUTE FUNCTION verify_customer_advance_designation();

CREATE FUNCTION reject_advance_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CUSTOMER_ADVANCE_IMMUTABLE';
END $$;
CREATE TRIGGER immutable_customer_advance BEFORE UPDATE OR DELETE ON accounting_customer_advance_movements
  FOR EACH ROW EXECUTE FUNCTION reject_advance_change();

GRANT SELECT, INSERT ON TABLE public.accounting_customer_advance_movements TO sabalan_application_runtime;
