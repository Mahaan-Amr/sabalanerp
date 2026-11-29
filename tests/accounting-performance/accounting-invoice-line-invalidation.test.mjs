import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const migration = new URL('../../backend/prisma/migrations/20261129120000_accounting_dashboard_invoice_line_insert_batch/migration.sql', import.meta.url);
const legacyMigration = new URL('../../backend/prisma/migrations/20261129121000_accounting_dashboard_contract_child_insert_batch/migration.sql', import.meta.url);
const compose = ['compose', '-f', 'docker-compose.local.yml'];

function runTriggerScenario(setup, scenario) {
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT,
    'Use the default local Docker target for this test');
  const state = spawnSync('docker', [...compose, 'ps', '--format', 'json', 'postgres'], {
    cwd: root, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(state.status, 0, state.error?.message ?? state.stderr);
  assert.match(state.stdout, /"Name"\s*:\s*"sabalanerp-local-postgres-1"/);
  assert.match(state.stdout, /"Health"\s*:\s*"healthy"/);
  const context = spawnSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
    cwd: root, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(context.status, 0, context.error?.message ?? context.stderr);
  assert.match(context.stdout, /^(npipe|unix):\/\//);

  const schema = `invoice_line_invalidation_${randomUUID().replaceAll('-', '')}`;
  const sql = `
    BEGIN;
    SET LOCAL statement_timeout = '10s';
    CREATE SCHEMA ${schema};
    SET LOCAL search_path = ${schema}, public;

    CREATE TABLE accounting_financial_records
      (LIKE public.accounting_financial_records INCLUDING DEFAULTS);
    ALTER TABLE accounting_financial_records ADD PRIMARY KEY (id);
    CREATE TABLE accounting_invoice_candidate_items
      (LIKE public.accounting_invoice_candidate_items INCLUDING ALL);
    ALTER TABLE accounting_invoice_candidate_items ADD FOREIGN KEY ("invoiceId")
      REFERENCES accounting_financial_records(id) ON DELETE CASCADE;
    CREATE TABLE accounting_dashboard_change_versions
      (LIKE public.accounting_dashboard_change_versions INCLUDING ALL);
    CREATE TABLE sales_contracts (id text PRIMARY KEY, "partnerCaseId" text, "partnerKind" text);
    CREATE TABLE partner_sale_cases (id text PRIMARY KEY, "internalRecordId" text);
    CREATE TABLE contract_items (
      id text PRIMARY KEY, "contractId" text NOT NULL REFERENCES sales_contracts(id) ON DELETE CASCADE
    );
    CREATE TABLE payments (
      id text PRIMARY KEY, "contractId" text NOT NULL REFERENCES sales_contracts(id) ON DELETE CASCADE
    );
    CREATE TABLE payment_installments (
      id text PRIMARY KEY, "paymentId" text NOT NULL REFERENCES payments(id) ON DELETE CASCADE
    );

    CREATE TRIGGER accounting_dashboard_invoice_item_change
      AFTER INSERT OR UPDATE OR DELETE ON accounting_invoice_candidate_items
      FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();
    CREATE TRIGGER accounting_dashboard_contract_item_change
      AFTER INSERT OR UPDATE OR DELETE ON contract_items
      FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();
    CREATE TRIGGER accounting_dashboard_legacy_payment_change
      AFTER INSERT OR UPDATE OR DELETE ON payments
      FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();
    CREATE TRIGGER accounting_dashboard_installment_change
      AFTER INSERT OR UPDATE OR DELETE ON payment_installments
      FOR EACH ROW EXECUTE FUNCTION mark_accounting_dashboard_change();

    ${readFileSync(migration, 'utf8')}
    ${readFileSync(legacyMigration, 'utf8')}

    ${setup}

    GRANT USAGE ON SCHEMA ${schema} TO sabalan_application_runtime;
    GRANT SELECT ON accounting_financial_records, sales_contracts, partner_sale_cases
      TO sabalan_application_runtime;
    GRANT DELETE ON accounting_financial_records TO sabalan_application_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON accounting_invoice_candidate_items, contract_items,
      payments, payment_installments
      TO sabalan_application_runtime;
    GRANT SELECT, INSERT, UPDATE ON accounting_dashboard_change_versions
      TO sabalan_application_runtime;
    SET LOCAL ROLE sabalan_application_runtime;

    ${scenario}

    ROLLBACK;
  `;
  const result = spawnSync('docker', [...compose, 'exec', '-T', 'postgres',
    'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'sabalanerp'], {
    cwd: root, input: sql, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
}

test('bulk invoice line inserts advance a shared revision bucket with one database write', () => {
  // Both fixture line IDs hash to bucket 1 in the deployed 32-bucket scheme.
  runTriggerScenario(`
    INSERT INTO accounting_financial_records (id, kind, "sourceKind", "createdBy", "updatedAt")
    VALUES ('ordinary-invoice', 'INVOICE_CANDIDATE', 'SALES_CONTRACT', 'fixture', now());
    INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
    VALUES ('ordinary:workspace', 1, 10);
  `, `
    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES ('fixture-line-14', 'ordinary-invoice', 'fixture', now()),
      ('fixture-line-20', 'ordinary-invoice', 'fixture', now());

    DO $test$
    DECLARE observed jsonb;
    DECLARE writes bigint;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v)) INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[{"scope":"ordinary:workspace","bucket":1,"revision":12}]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revision: %', observed;
      END IF;
      SELECT n_tup_upd INTO writes FROM pg_stat_xact_user_tables
      WHERE relid = 'accounting_dashboard_change_versions'::regclass;
      IF writes IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'Expected one revision update for the shared bucket, got %', writes;
      END IF;
    END;
    $test$;

    DELETE FROM accounting_invoice_candidate_items WHERE "invoiceId" = 'ordinary-invoice';

    DO $test$
    DECLARE revision_after_delete bigint;
    DECLARE writes bigint;
    BEGIN
      SELECT revision INTO revision_after_delete FROM accounting_dashboard_change_versions
      WHERE scope = 'ordinary:workspace' AND bucket = 1;
      SELECT n_tup_upd INTO writes FROM pg_stat_xact_user_tables
      WHERE relid = 'accounting_dashboard_change_versions'::regclass;
      IF revision_after_delete IS DISTINCT FROM 14 OR writes IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Expected one more revision update for the deleted batch, got % writes', writes;
      END IF;
    END;
    $test$;
  `);
});

const legacyOwners = `
  INSERT INTO partner_sale_cases VALUES ('partner-case', 'owner-a');
  INSERT INTO sales_contracts VALUES ('ordinary-contract', NULL, NULL),
    ('partner-contract', 'partner-case', 'PARTNER_CUSTOMER'),
    ('unresolved-contract', NULL, 'PARTNER_CUSTOMER');
  INSERT INTO accounting_dashboard_change_versions (scope, bucket, revision)
  VALUES ('ordinary:workspace', 1, 10), ('partner:owner-a:workspace', 1, 20);
`;

test('bulk contract item inserts combine same-bucket writes within each visible owner', () => {
  runTriggerScenario(legacyOwners, `
    INSERT INTO contract_items (id, "contractId")
    VALUES ('fixture-line-14', 'ordinary-contract'), ('fixture-line-20', 'ordinary-contract'),
      ('fixture-line-47', 'partner-contract'), ('fixture-line-5', 'partner-contract'),
      ('fixture-line-17', 'unresolved-contract');

    DO $test$
    DECLARE observed jsonb;
    DECLARE writes bigint;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v) ORDER BY scope, bucket)
      INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[
        {"scope":"ordinary:workspace","bucket":1,"revision":12},
        {"scope":"partner:owner-a:workspace","bucket":1,"revision":22}
      ]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revisions after contract item insert: %', observed;
      END IF;
      SELECT n_tup_upd INTO writes FROM pg_stat_xact_user_tables
      WHERE relid = 'accounting_dashboard_change_versions'::regclass;
      IF writes IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Expected one revision update for each visible contract owner, got %', writes;
      END IF;
    END;
    $test$;
  `);
});

test('bulk payments and installments both preserve ordinary and Partner dashboard revisions', () => {
  runTriggerScenario(legacyOwners, `
    INSERT INTO payments (id, "contractId")
    VALUES ('fixture-line-14', 'ordinary-contract'), ('fixture-line-20', 'ordinary-contract'),
      ('fixture-line-47', 'partner-contract'), ('fixture-line-5', 'partner-contract'),
      ('fixture-line-17', 'unresolved-contract');

    INSERT INTO payment_installments (id, "paymentId")
    VALUES ('fixture-line-14', 'fixture-line-14'), ('fixture-line-20', 'fixture-line-14'),
      ('fixture-line-47', 'fixture-line-47'), ('fixture-line-5', 'fixture-line-5'),
      ('fixture-line-17', 'fixture-line-17');

    DO $test$
    DECLARE observed jsonb;
    DECLARE writes bigint;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v) ORDER BY scope, bucket)
      INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[
        {"scope":"ordinary:workspace","bucket":1,"revision":14},
        {"scope":"partner:owner-a:workspace","bucket":1,"revision":24}
      ]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revisions after payment and installment inserts: %', observed;
      END IF;
      SELECT n_tup_upd INTO writes FROM pg_stat_xact_user_tables
      WHERE relid = 'accounting_dashboard_change_versions'::regclass;
      IF writes IS DISTINCT FROM 4 THEN
        RAISE EXCEPTION 'Expected one revision update per owner for each insert, got %', writes;
      END IF;
    END;
    $test$;
  `);
});

const mixedOwners = `
  INSERT INTO partner_sale_cases VALUES ('partner-case', 'owner-a'), ('other-case', 'owner-b');
  INSERT INTO sales_contracts VALUES ('partner-contract', 'partner-case', 'PARTNER_CUSTOMER'),
    ('other-contract', 'other-case', 'PARTNER_CUSTOMER');
  INSERT INTO accounting_financial_records
    (id, kind, "sourceKind", "sourceId", "contractId", metadata, "sourceSnapshot", "createdBy", "updatedAt")
  VALUES
    ('ordinary-invoice', 'INVOICE_CANDIDATE', 'SALES_CONTRACT', NULL, NULL, NULL, '{"partnerCaseId":null}', 'fixture', now()),
    ('partner-direct', 'INVOICE_CANDIDATE', 'PARTNER_INTERNAL_RECORD', 'owner-a', NULL, NULL, NULL, 'fixture', now()),
    ('partner-via-contract', 'INVOICE_CANDIDATE', 'SALES_CONTRACT', NULL, 'partner-contract', NULL, NULL, 'fixture', now()),
    ('conflicting-invoice', 'INVOICE_CANDIDATE', 'PARTNER_INTERNAL_RECORD', 'owner-a', 'other-contract', NULL, NULL, 'fixture', now()),
    ('unresolved-invoice', 'INVOICE_CANDIDATE', 'SALES_CONTRACT', NULL, NULL, '{"partnerFact":false}', NULL, 'fixture', now());
`;

test('mixed invoice line inserts invalidate only the visible owner of each inserted line', () => {
  runTriggerScenario(mixedOwners, `
    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES ('fixture-line-14', 'ordinary-invoice', 'fixture', now());

    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES
      ('fixture-line-14', 'partner-direct', 'fixture', now()),
      ('fixture-line-47', 'ordinary-invoice', 'fixture', now()),
      ('fixture-line-5', 'partner-direct', 'fixture', now()),
      ('fixture-line-10', 'partner-via-contract', 'fixture', now()),
      ('fixture-line-16', 'partner-direct', 'fixture', now()),
      ('fixture-line-31', 'conflicting-invoice', 'fixture', now()),
      ('fixture-line-17', 'unresolved-invoice', 'fixture', now())
    ON CONFLICT (id) DO NOTHING;

    DO $test$
    DECLARE observed jsonb;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v) ORDER BY scope, bucket)
      INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[
        {"scope":"ordinary:workspace","bucket":1,"revision":2},
        {"scope":"partner:owner-a:workspace","bucket":1,"revision":1},
        {"scope":"partner:owner-a:workspace","bucket":2,"revision":2}
      ]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revisions after mixed insert: %', observed;
      END IF;
    END;
    $test$;
  `);
});

test('invoice line updates and deletes still invalidate their previous and new owners', () => {
  runTriggerScenario(mixedOwners, `
    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES ('fixture-line-14', 'ordinary-invoice', 'fixture', now());

    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES ('fixture-line-14', 'partner-direct', 'fixture', now()),
      ('fixture-line-40', 'ordinary-invoice', 'fixture', now())
    ON CONFLICT (id) DO UPDATE SET "invoiceId" = EXCLUDED."invoiceId";

    UPDATE accounting_invoice_candidate_items SET description = description
      WHERE id = 'fixture-line-14';
    DELETE FROM accounting_invoice_candidate_items WHERE id = 'fixture-line-14';

    DO $test$
    DECLARE observed jsonb;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v) ORDER BY scope, bucket)
      INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[
        {"scope":"ordinary:workspace","bucket":1,"revision":2},
        {"scope":"ordinary:workspace","bucket":8,"revision":1},
        {"scope":"partner:owner-a:workspace","bucket":1,"revision":2}
      ]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revisions after upsert and delete: %', observed;
      END IF;
    END;
    $test$;
  `);
});

test('cascading invoice line deletion keeps the missing-parent fallback', () => {
  runTriggerScenario(mixedOwners, `
    INSERT INTO accounting_invoice_candidate_items (id, "invoiceId", description, "updatedAt")
    VALUES ('fixture-line-14', 'partner-direct', 'fixture', now()),
      ('fixture-line-20', 'partner-direct', 'fixture', now());

    DELETE FROM accounting_financial_records WHERE id = 'partner-direct';

    DO $test$
    DECLARE observed jsonb;
    BEGIN
      SELECT jsonb_agg(to_jsonb(v) ORDER BY scope, bucket)
        INTO observed FROM accounting_dashboard_change_versions AS v;
      IF observed IS DISTINCT FROM '[
        {"scope":"ordinary:workspace","bucket":1,"revision":2},
        {"scope":"partner:owner-a:workspace","bucket":1,"revision":2}
      ]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected dashboard revisions after cascading delete: %', observed;
      END IF;
    END;
    $test$;
  `);
});
