CREATE FUNCTION accounting_dashboard_contract_child_owner(child_table text, parent_id text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT accounting_dashboard_contract_owner(
    CASE WHEN child_table = 'payment_installments'
      THEN (SELECT "contractId" FROM payments WHERE id = parent_id)
      ELSE parent_id
    END
  );
$$;

CREATE FUNCTION mark_accounting_dashboard_contract_child_updates()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_key text := CASE WHEN TG_TABLE_NAME = 'payment_installments' THEN 'paymentId' ELSE 'contractId' END;
BEGIN
  WITH changed AS MATERIALIZED (
    SELECT before_row.id AS before_id, after_row.id AS after_id,
      to_jsonb(before_row) ->> parent_key AS before_parent,
      to_jsonb(after_row) ->> parent_key AS after_parent
    FROM before_children AS before_row
    FULL JOIN after_children AS after_row ON before_row.id = after_row.id
    WHERE before_row IS DISTINCT FROM after_row
  ), parent_ids AS (
    SELECT before_parent AS parent_id FROM changed WHERE before_id IS NOT NULL
    UNION
    SELECT after_parent AS parent_id FROM changed WHERE after_id IS NOT NULL
  ), owners AS MATERIALIZED (
    SELECT parent_id, accounting_dashboard_contract_child_owner(TG_TABLE_NAME, parent_id) AS owner
    FROM parent_ids
  ), changes AS (
    SELECT changed.*, before_owner.owner AS before_scope, after_owner.owner AS after_scope
    FROM changed
    LEFT JOIN owners AS before_owner ON before_owner.parent_id = changed.before_parent
    LEFT JOIN owners AS after_owner ON after_owner.parent_id = changed.after_parent
  ), affected AS (
    SELECT before_scope AS owner, before_id AS child_id FROM changes WHERE before_scope IS NOT NULL
    UNION ALL
    SELECT after_scope AS owner, after_id AS child_id FROM changes
    WHERE after_scope IS NOT NULL AND after_scope IS DISTINCT FROM before_scope
  )
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    SELECT owner || ':workspace', (hashtext(child_id)::bigint & 31)::smallint, count(*)
    FROM affected
    GROUP BY 1, 2
    ORDER BY 1, 2
    ON CONFLICT (scope, bucket) DO UPDATE
      SET revision = accounting_dashboard_change_versions.revision + EXCLUDED.revision;
  RETURN NULL;
END;
$$;

CREATE FUNCTION mark_accounting_dashboard_contract_child_deletes()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_key text := CASE WHEN TG_TABLE_NAME = 'payment_installments' THEN 'paymentId' ELSE 'contractId' END;
BEGIN
  WITH deleted AS MATERIALIZED (
    SELECT id, to_jsonb(child) ->> parent_key AS parent_id FROM before_children AS child
  ), owners AS MATERIALIZED (
    SELECT parent_id, accounting_dashboard_contract_child_owner(TG_TABLE_NAME, parent_id) AS owner
    FROM (SELECT DISTINCT parent_id FROM deleted) AS parents
  )
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    SELECT owners.owner || ':workspace', (hashtext(deleted.id)::bigint & 31)::smallint, count(*)
    FROM deleted JOIN owners USING (parent_id)
    WHERE owners.owner IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1, 2
    ON CONFLICT (scope, bucket) DO UPDATE
      SET revision = accounting_dashboard_change_versions.revision + EXCLUDED.revision;
  RETURN NULL;
END;
$$;

DROP TRIGGER accounting_dashboard_contract_item_change ON contract_items;
DROP TRIGGER accounting_dashboard_legacy_payment_change ON payments;
DROP TRIGGER accounting_dashboard_installment_change ON payment_installments;

DO $$
DECLARE
  child_table text;
BEGIN
  FOREACH child_table IN ARRAY ARRAY['contract_items', 'payments', 'payment_installments']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER accounting_dashboard_child_update AFTER UPDATE ON %I
        REFERENCING OLD TABLE AS before_children NEW TABLE AS after_children
        FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_contract_child_updates()', child_table);
    EXECUTE format(
      'CREATE TRIGGER accounting_dashboard_child_delete AFTER DELETE ON %I
        REFERENCING OLD TABLE AS before_children
        FOR EACH STATEMENT EXECUTE FUNCTION mark_accounting_dashboard_contract_child_deletes()', child_table);
  END LOOP;
END;
$$;
