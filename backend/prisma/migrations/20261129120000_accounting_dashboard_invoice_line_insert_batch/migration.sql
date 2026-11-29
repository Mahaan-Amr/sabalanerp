CREATE FUNCTION mark_accounting_dashboard_invoice_item_batch()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Compute the existing owner once per invoice, even if it has many lines.
  WITH invoice_owners AS MATERIALIZED (
    SELECT invoice."invoiceId",
      accounting_dashboard_financial_owner(invoice."invoiceId") AS owner
    FROM (SELECT DISTINCT "invoiceId" FROM changed_invoice_items) AS invoice
  )
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    SELECT invoice_owners.owner || ':workspace',
      (hashtext(item.id)::bigint & 31)::smallint,
      count(*)
    FROM changed_invoice_items AS item
    JOIN invoice_owners USING ("invoiceId")
    WHERE invoice_owners.owner IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1, 2
    ON CONFLICT (scope, bucket) DO UPDATE
      SET revision = accounting_dashboard_change_versions.revision + EXCLUDED.revision;

  RETURN NULL;
END;
$$;

-- Switch the two trigger definitions in the same transaction.
DO $$
BEGIN
  CREATE OR REPLACE TRIGGER accounting_dashboard_invoice_item_change
    AFTER UPDATE ON accounting_invoice_candidate_items
    FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();

  CREATE TRIGGER accounting_dashboard_invoice_item_insert
    AFTER INSERT ON accounting_invoice_candidate_items
    REFERENCING NEW TABLE AS changed_invoice_items
    FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_invoice_item_batch();

  CREATE TRIGGER accounting_dashboard_invoice_item_delete
    AFTER DELETE ON accounting_invoice_candidate_items
    REFERENCING OLD TABLE AS changed_invoice_items
    FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_invoice_item_batch();
END;
$$;
