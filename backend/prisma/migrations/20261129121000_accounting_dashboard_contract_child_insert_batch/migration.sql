CREATE FUNCTION mark_accounting_dashboard_contract_child_inserts()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH contract_owners AS MATERIALIZED (
    SELECT contract."contractId",
      accounting_dashboard_contract_owner(contract."contractId") AS owner
    FROM (SELECT DISTINCT "contractId" FROM inserted_contract_children) AS contract
  )
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    SELECT contract_owners.owner || ':workspace',
      (hashtext(child.id)::bigint & 31)::smallint,
      count(*)
    FROM inserted_contract_children AS child
    JOIN contract_owners USING ("contractId")
    WHERE contract_owners.owner IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1, 2
    ON CONFLICT (scope, bucket) DO UPDATE
      SET revision = accounting_dashboard_change_versions.revision + EXCLUDED.revision;

  RETURN NULL;
END;
$$;

CREATE FUNCTION mark_accounting_dashboard_installment_inserts()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH payment_owners AS MATERIALIZED (
    SELECT installment."paymentId", accounting_dashboard_contract_owner(payment."contractId") AS owner
    FROM (SELECT DISTINCT "paymentId" FROM inserted_installments) AS installment
    LEFT JOIN payments AS payment ON payment.id = installment."paymentId"
  )
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    SELECT payment_owners.owner || ':workspace',
      (hashtext(installment.id)::bigint & 31)::smallint,
      count(*)
    FROM inserted_installments AS installment
    JOIN payment_owners USING ("paymentId")
    WHERE payment_owners.owner IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1, 2
    ON CONFLICT (scope, bucket) DO UPDATE
      SET revision = accounting_dashboard_change_versions.revision + EXCLUDED.revision;

  RETURN NULL;
END;
$$;

DO $$
BEGIN
  CREATE OR REPLACE TRIGGER accounting_dashboard_contract_item_change
    AFTER UPDATE OR DELETE ON contract_items
    FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();

  CREATE TRIGGER accounting_dashboard_contract_item_insert
    AFTER INSERT ON contract_items
    REFERENCING NEW TABLE AS inserted_contract_children
    FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_contract_child_inserts();

  CREATE OR REPLACE TRIGGER accounting_dashboard_legacy_payment_change
    AFTER UPDATE OR DELETE ON payments
    FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();

  CREATE TRIGGER accounting_dashboard_legacy_payment_insert
    AFTER INSERT ON payments
    REFERENCING NEW TABLE AS inserted_contract_children
    FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_contract_child_inserts();

  CREATE OR REPLACE TRIGGER accounting_dashboard_installment_change
    AFTER UPDATE OR DELETE ON payment_installments
    FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();

  CREATE TRIGGER accounting_dashboard_installment_insert
    AFTER INSERT ON payment_installments
    REFERENCING NEW TABLE AS inserted_installments
    FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_installment_inserts();
END;
$$;
