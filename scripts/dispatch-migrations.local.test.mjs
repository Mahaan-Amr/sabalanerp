import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { dockerTestDatabases } from './lib/local-test-databases.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrations = new URL('../backend/prisma/migrations/', import.meta.url);
function migration(name) {
  const sql = readFileSync(new URL(name + '/migration.sql', migrations), 'utf8').replaceAll('\r\n', '\n');
  // Historical bootstraps must never provision cluster roles from a test.
  const isolated = sql.replace(/CREATE ROLE sabalan_\w+\s+NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOREPLICATION NOBYPASSRLS;/gi,
    "RAISE EXCEPTION 'Missing local role';");
  assert.doesNotMatch(isolated, /\b(?:CREATE|ALTER|DROP)\s+(?:ROLE|USER|DATABASE)\b|^\s*\\/im);
  return isolated;
}

function runDocker(args, input) {
  return execFileSync('docker', args, { cwd: root, encoding: 'utf8', windowsHide: true,
    stdio: 'pipe', input, timeout: 240000 }).trim();
}

const fixture = `
INSERT INTO crm_customers (id,"firstName","lastName","updatedAt") VALUES ('buyer','Test','Buyer',now());
INSERT INTO project_addresses (id,"customerId",address,"updatedAt") VALUES ('site','buyer','Test',now());
INSERT INTO logistics_loadings (id,"loadingNumber","customerId","projectId","createdBy","updatedAt")
VALUES ('load','001','buyer','site','actor',now());
INSERT INTO sales_dispatch_invoices (id,"loadingId","requestKey","sourceHash",snapshot,pdf,"pdfSha256","issuedBy")
VALUES ('old','load','original',repeat('a',64),'{}','pdf',repeat('b',64),'actor');`;

const access = `
SET ROLE sabalan_application_runtime;
SELECT 'acl', current_user, t, has_table_privilege(t,'SELECT'), has_table_privilege(t,'INSERT'),
  has_any_column_privilege(t,'UPDATE'), has_table_privilege(t,'DELETE')
FROM unnest(ARRAY['accounting_customer_advance_movements','project_return_postings',
  'project_return_credit_reversals','sales_dispatch_invoices']) t;
RESET ROLE;`;

const qualifications = `
BEGIN ISOLATION LEVEL SERIALIZABLE;
INSERT INTO external_drivers (id,"firstName","lastName","nationalCode",phone,"createdBy")
SELECT t,'Test','Driver',t,t,'actor' FROM unnest(ARRAY['a','b']) t;
INSERT INTO external_vehicles (id,"vehicleType","createdBy")
SELECT t,'truck','actor' FROM unnest(ARRAY['a','b']) t;
INSERT INTO guard_driver_queue_turns (id,"driverSource","externalDriverId","externalVehicleId","admittedBy","admissionSnapshot","integrityHash","updatedAt")
SELECT t,'EXTERNAL',t,t,'actor','{}',repeat(t,64),now() FROM unnest(ARRAY['a','b']) t;

-- Test-only assumption: prior provisioning supplied legacy invoice rights.
-- These grants and owner-seeded turns disappear with this transaction.
GRANT SELECT, INSERT, UPDATE ON sales_dispatch_invoices TO sabalan_application_runtime;
GRANT USAGE ON SEQUENCE sales_dispatch_invoice_number_seq TO sabalan_application_runtime;
SET LOCAL ROLE sabalan_application_runtime;
DO $probe$
BEGIN
  BEGIN
    INSERT INTO sales_dispatch_invoices (id,"loadingId","requestKey","sourceHash",snapshot,pdf,"pdfSha256","issuedBy","queueTurnId")
    VALUES ('overlap','load','new',repeat('c',64),'{"drivers":[{"id":"a"}],"evidence":[{}]}','pdf',repeat('d',64),'actor','a');
    RAISE EXCEPTION 'Accepted trip over legacy invoice';
  EXCEPTION WHEN unique_violation THEN
    IF SQLERRM <> 'Loading invoice overlaps active trip scope' THEN RAISE; END IF;
  END;
END $probe$;
UPDATE sales_dispatch_invoices SET "voidedAt"=now(), "voidedBy"='actor', "voidReason"='split' WHERE id='old';
INSERT INTO sales_dispatch_invoices (id,"loadingId","requestKey","sourceHash",snapshot,pdf,"pdfSha256","issuedBy","queueTurnId","splitFromId")
SELECT t,'load',t,repeat(t,64),jsonb_build_object('drivers',jsonb_build_array(jsonb_build_object('id',t)),'evidence','[{}]'::jsonb),
       'pdf',repeat(t,64),'actor',t,'old' FROM unnest(ARRAY['a','b']) t;
SELECT 'split',current_user,count(*) FROM sales_dispatch_invoices WHERE "loadingId"='load' AND "voidedAt" IS NULL;
ROLLBACK;
SELECT 'restored',id,"requestKey","queueTurnId" IS NULL,"voidedAt" IS NULL FROM sales_dispatch_invoices;
`;

function rejectUnexpectedPrivilege(grant) {
  return `DO $probe$
  BEGIN
    BEGIN
      GRANT UPDATE ON project_return_postings TO sabalan_application_runtime;
      EXECUTE $candidate$${grant}$candidate$;
      RAISE EXCEPTION 'Accepted UPDATE privilege';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'PROJECT_RETURN_POSTING_RUNTIME_ACL_UNEXPECTED:%' THEN RAISE; END IF;
    END;
  END $probe$;`;
}

test('#550 runtime privilege checks and legacy split rollback with simulated invoice grants', () => {
  const history = readdirSync(migrations, { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name < '20261221').map(e => e.name).sort();
  assert.equal(history.at(-1), '20261217120000_reuse_partner_approved_allocation_pricing');
  const upgrade = [
    '20261221155300_customer_advance_movements', '20261221155600_dispatch_invoice_trip',
    '20261221155700_trip_reservations', '20261221155800_dispatch_settlement',
    '20261221156300_project_return_delivery', '20261221160000_project_return_postings',
  ];
  const grant = migration('20261221160100_project_return_posting_runtime_permission');
  // Preserve transaction-scoped temp tables in historical Prisma scripts.
  const baseline = history.map(migration).map(sql => /^BEGIN;/m.test(sql) ? sql : `BEGIN;\n${sql}\nCOMMIT;`);
  const sql = [...baseline, fixture, ...upgrade.map(migration), access,
    rejectUnexpectedPrivilege(grant), grant, access, qualifications].join('\n');
  const name = 'sabalanerp_concurrency_' + randomBytes(8).toString('hex');
  const target = () => runDocker(['compose','-f','docker-compose.local.yml','-p','sabalanerp-local','ps','--quiet','--no-trunc','postgres']);
  const id = target();
  assert.match(id, /^[0-9a-f]{64}$/);
  const drop = dockerTestDatabases(root, {
    docker(args, input) {
      // Bind the helper's verified create/cleanup target to the migration session.
      if (args[0] === 'exec') assert.equal(args[2], id);
      try { return runDocker(args, input); }
      catch { throw Error('Could not verify or manage local test databases'); }
    },
  }).create(name);
  try {
    assert.equal(target(), id);
    const result = runDocker(['exec','-i',id,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',name],
      'SET client_min_messages = warning;\n' + sql + '\n');
    const permissions = result.split(/\r?\n/).filter(line => line.startsWith('acl|'));
    assert.equal(permissions[7], permissions[3], 'posting grants must leave invoice rights unchanged');
    assert.deepEqual(permissions.slice(1,3), ['project_return_postings','project_return_credit_reversals']
      .map(table => 'acl|sabalan_application_runtime|' + table + '|f|f|f|f'));
    assert.deepEqual(result.split(/\r?\n/).filter(line => /^(split|restored)\|/.test(line)),
      ['split|sabalan_application_runtime|2', 'restored|old|original|t|t']);
    assert.deepEqual(permissions.slice(4,7), ['accounting_customer_advance_movements','project_return_postings',
      'project_return_credit_reversals'].map(table => 'acl|sabalan_application_runtime|' + table + '|t|t|f|f'));
  } finally {
    drop();
  }
});
