BEGIN;
-- NULL retains the frozen whole-loading scope of pre-trip invoices.
ALTER TABLE sales_dispatch_invoices
  ADD COLUMN "splitFromId" TEXT REFERENCES sales_dispatch_invoices(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT sales_invoice_single_predecessor CHECK ("splitFromId" IS NULL OR ("queueTurnId" IS NOT NULL AND "replacesId" IS NULL)),
  ADD COLUMN "queueTurnId" TEXT REFERENCES guard_driver_queue_turns(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT sales_invoice_trip_evidence CHECK ("queueTurnId" IS NULL OR
    (jsonb_array_length(snapshot->'drivers') = 1 AND snapshot #>> '{drivers,0,id}' = "queueTurnId"
      AND jsonb_array_length(snapshot->'evidence') = 1) IS TRUE);

CREATE UNIQUE INDEX sales_dispatch_invoices_active_trip ON sales_dispatch_invoices ("queueTurnId")
  WHERE "voidedAt" IS NULL AND "queueTurnId" IS NOT NULL;
DROP INDEX sales_dispatch_invoices_active_loading;
CREATE UNIQUE INDEX sales_dispatch_invoices_active_legacy ON sales_dispatch_invoices ("loadingId")
  WHERE "voidedAt" IS NULL AND "queueTurnId" IS NULL;

-- Old clients write NULL and acquire this same lock. Check both directions
-- under the issuing transaction's serializable isolation.
CREATE FUNCTION check_sales_invoice_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('SALES_INVOICE:' || NEW."loadingId"));
  IF EXISTS (
    SELECT 1 FROM sales_dispatch_invoices
    WHERE "loadingId" = NEW."loadingId" AND "voidedAt" IS NULL
      AND ("queueTurnId" IS NULL OR NEW."queueTurnId" IS NULL)
  ) THEN
    RAISE EXCEPTION 'Loading invoice overlaps active trip scope' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_dispatch_invoice_scope BEFORE INSERT ON sales_dispatch_invoices
FOR EACH ROW WHEN (NEW."voidedAt" IS NULL) EXECUTE FUNCTION check_sales_invoice_scope();
COMMIT;
