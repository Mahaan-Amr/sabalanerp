import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { applyProtectedDatabaseRoles, captureProtectedDatabaseRoles, promoteProtectedDatabaseStage, verifyPromotedProtectedDatabaseRoles } from '../protectedDatabaseRoleRecovery';

const { Client } = require('pg') as { Client: new (config: { connectionString: string }) => {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, values?: string[]): Promise<{ rows: Array<Record<string, unknown>> }>;
} };

const localUrl = process.env.SABALAN_ROLE_RECOVERY_TEST_DATABASE_URL;

for (const scope of ['none', 'customers', 'cheques']) test(`protected staging recovers exact ACLs ${scope} Sepidar opening`, { skip: !localUrl }, async () => {
  const withSepidar = scope !== 'none';
  const base = new URL(localUrl!);
  assert.equal(base.hostname, '127.0.0.1');
  assert.equal(base.port, '55432');
  assert.equal(base.pathname, '/postgres');
  const suffix = randomBytes(6).toString('hex');
  const source = `sabalan_acl_source_${suffix}`;
  const target = `sabalan_acl_target_${suffix}`;
  const safety = `sabalan_safety_${suffix}`;
  const stage = `sabalan_restore_${suffix}`;
  const roles = { runtime: `sabalan_acl_runtime_${suffix}`, controller: `sabalan_acl_control_${suffix}` };
  const urlFor = (name: string) => new URL(`/${name}`, base).toString();
  const runtimeSecret = randomBytes(24).toString('hex');
  const runtimeUrl = new URL(urlFor(stage));
  runtimeUrl.username = roles.runtime;
  runtimeUrl.password = runtimeSecret;
  const admin = new Client({ connectionString: base.toString() });
  await admin.connect();
  const sepidar = 'sabalan_sepidar_opening_controller';
  const openingLock = 'public.sepidar_customer_opening_lock(text, text, text)';
  const openingRegister = 'public.sepidar_customer_opening_register_manifest(text, text, text, text, text)';
  const openingRead = 'public.sepidar_customer_opening_runtime_admitted(text, text, text, text, text, timestamptz, text, text, text, text, text, text)';
  let testOwnsSepidarRole = false;
  try {
    if (withSepidar && !(await admin.query('SELECT oid FROM pg_roles WHERE rolname = $1', [sepidar])).rows.length) {
      await admin.query(`CREATE ROLE ${sepidar} NOINHERIT`);
      testOwnsSepidarRole = true;
    }
    await admin.query(`CREATE ROLE ${roles.runtime} LOGIN NOINHERIT PASSWORD '${runtimeSecret}'; CREATE ROLE ${roles.controller} NOINHERIT`);
    await admin.query(`CREATE DATABASE ${source}`);
    await admin.query(`CREATE DATABASE ${target}`);
    await admin.query(`CREATE DATABASE ${stage} CONNECTION LIMIT 0`);
    const createObjects = `
      CREATE TABLE public.business (id serial PRIMARY KEY);
      CREATE FUNCTION public.authority(text) RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT $1';
      CREATE FUNCTION public.authority(integer) RETURNS integer LANGUAGE sql AS 'SELECT $1';
      CREATE FUNCTION public.disable_public() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
    `;
    const sourceClient = new Client({ connectionString: urlFor(source) });
    await sourceClient.connect();
    try {
      await sourceClient.query(createObjects);
      await sourceClient.query(`
        INSERT INTO public.business DEFAULT VALUES;
        GRANT SELECT, INSERT ON public.business TO ${roles.runtime};
        GRANT USAGE ON SEQUENCE public.business_id_seq TO ${roles.runtime};
        REVOKE CONNECT, TEMPORARY ON DATABASE ${source} FROM PUBLIC;
        GRANT CONNECT ON DATABASE ${source} TO ${roles.runtime}, ${roles.controller};
        REVOKE EXECUTE ON FUNCTION public.authority(text), public.disable_public() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.authority(text) TO ${roles.controller};
        REVOKE USAGE ON SCHEMA public FROM PUBLIC;
        GRANT USAGE ON SCHEMA public TO ${roles.runtime}, ${roles.controller};
      `);
      if (scope === 'cheques') {
        await sourceClient.query(`
          CREATE TABLE public.seller_goal_indicators ("version" integer, "archivedAt" timestamptz, "archivedById" text, "label" text);
          CREATE TABLE public.seller_goals ("version" integer, "archivedAt" timestamptz, "sellerId" text);
          CREATE TABLE public.sales_team_goals ("version" integer, "archivedAt" timestamptz, "name" text);
          GRANT SELECT, INSERT ON public.seller_goal_indicators, public.seller_goals, public.sales_team_goals TO ${roles.runtime};
          GRANT UPDATE ("version", "archivedAt", "archivedById") ON public.seller_goal_indicators TO ${roles.runtime};
          GRANT UPDATE ("version", "archivedAt") ON public.seller_goals, public.sales_team_goals TO ${roles.runtime};
          GRANT UPDATE ("name") ON public.sales_team_goals TO ${roles.runtime};
        `);
        await assert.rejects(captureProtectedDatabaseRoles(urlFor(source), roles, async () => {}),
          /ACL objects outside the supported role contract/);
        await sourceClient.query(`REVOKE UPDATE ("name") ON public.sales_team_goals FROM ${roles.runtime}`);
      }
      if (withSepidar) {
        await sourceClient.query(`
          CREATE TABLE public.sepidar_customer_opening_admissions (id text PRIMARY KEY);
          CREATE FUNCTION ${openingLock} RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT true';
          CREATE FUNCTION ${openingRegister} RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT true';
          CREATE FUNCTION ${openingRead} RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false';
          REVOKE EXECUTE ON FUNCTION ${openingLock}, ${openingRegister}, ${openingRead} FROM PUBLIC;
          GRANT EXECUTE ON FUNCTION ${openingLock}, ${openingRegister} TO ${sepidar};
          GRANT EXECUTE ON FUNCTION ${openingRead} TO ${roles.runtime};
          GRANT CONNECT ON DATABASE ${source} TO ${sepidar};
          GRANT USAGE ON SCHEMA public TO ${sepidar};
        `);
      }
      if (scope === 'cheques') {
        const register = 'public.sepidar_cheque_batch_register(text, text, text, text, text)';
        const read = 'public.sepidar_opening_cheques_runtime_admitted(text, text, text, text)';
        await sourceClient.query(`
          CREATE TABLE public.sepidar_cheque_batch_admissions (id text PRIMARY KEY);
          CREATE FUNCTION ${register} RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT true';
          CREATE FUNCTION ${read} RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false';
          REVOKE EXECUTE ON FUNCTION ${register}, ${read} FROM PUBLIC;
          GRANT EXECUTE ON FUNCTION ${register} TO ${sepidar};
          GRANT EXECUTE ON FUNCTION ${read} TO ${roles.runtime};
        `);
      }
    } finally { await sourceClient.end(); }
    const compose = ['compose', '-f', 'docker-compose.local.yml'];
    const services = execFileSync('docker', [...compose, 'ps'], { encoding: 'utf8' });
    assert.match(services, /sabalanerp-local-postgres-1.+healthy/);
    const captured = await captureProtectedDatabaseRoles(urlFor(source), roles, async snapshot => {
      assert.match(snapshot, /^[0-9A-F-]+$/i);
      // The dump must import the exact authenticated ACL snapshot.
      const concurrent = new Client({ connectionString: urlFor(source) });
      await concurrent.connect();
      try { await concurrent.query('INSERT INTO public.business DEFAULT VALUES'); }
      finally { await concurrent.end(); }
      const postgres = [...compose, 'exec', '-T', 'postgres'];
      const dump = execFileSync('docker', [...postgres, 'pg_dump', '-U', 'postgres', '-d', source,
        '--format=custom', '--no-owner', '--no-privileges', '--snapshot', snapshot]);
      execFileSync('docker', [...postgres, 'pg_restore', '-U', 'postgres', '-d', stage,
        '--no-owner', '--no-privileges', '--exit-on-error'], { input: dump });
    });
    const foreign = structuredClone(captured);
    assert.equal(captured.roles.some(role => role.name === sepidar), withSepidar);
    foreign.objects.find(object => object.kind === 'TABLE')!.grants.push({
      grantee: roles.runtime, privilege: 'EXECUTE', grantable: false, grantor: captured.control,
    });
    await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, foreign, source), /outside the protected role contract/);
    await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, captured, 'different_source'), /snapshot identity/);
    if (withSepidar) {
      const broadened = structuredClone(captured);
      const gate = broadened.objects.find(object => object.name === 'sepidar_customer_opening_register_manifest')!;
      gate.grants.push({ grantee: roles.runtime, privilege: 'EXECUTE', grantable: false, grantor: captured.control });
      await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, broadened, source), /grants differ/);
    }
    if (scope === 'cheques') {
      assert.equal(captured.objects.filter(object => object.kind === 'COLUMN').length, 7);
      const broadenedColumn = structuredClone(captured);
      const scopedColumn = broadenedColumn.objects.find(object => object.kind === 'COLUMN')!;
      scopedColumn.grants[0].grantee = roles.controller;
      await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, broadenedColumn, source), /column grants differ/);
      const broadened = structuredClone(captured);
      const gate = broadened.objects.find(object => object.name === 'sepidar_cheque_batch_register')!;
      gate.grants.push({ grantee: roles.runtime, privilege: 'EXECUTE', grantable: false, grantor: captured.control });
      await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, broadened, source), /grants differ/);
    }
    if (testOwnsSepidarRole) {
      assert.equal(captured.roles.find(role => role.name === sepidar)?.validUntil, null);
      await admin.query('ALTER ROLE ' + sepidar + " LOGIN PASSWORD '" + randomBytes(24).toString('hex') + "' VALID UNTIL '-infinity'");
      await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, captured, source), /snapshot identity/);
      await admin.query('ALTER ROLE ' + sepidar + ' NOLOGIN');
      await assert.rejects(applyProtectedDatabaseRoles(urlFor(stage), roles, captured, source), /unsupported attributes/);
      await admin.query('ALTER ROLE ' + sepidar + ' PASSWORD NULL');
      const retired = await captureProtectedDatabaseRoles(urlFor(source), roles, async () => {});
      assert.deepEqual(retired.roles, captured.roles);
    }
    await applyProtectedDatabaseRoles(urlFor(stage), roles, captured, source);
    const privateStage = new Client({ connectionString: runtimeUrl.toString() });
    try {
      await assert.rejects(privateStage.connect(), { code: '53300' });
    } finally { await privateStage.end(); }
    const db = new Client({ connectionString: urlFor(stage) });
    await db.connect();
    try {
      const { rows } = await db.query(`
        SELECT (SELECT count(*)::integer FROM public.business) AS exact_snapshot,
               has_schema_privilege($1, 'public', 'USAGE') AS schema_usage,
               has_schema_privilege($1, 'public', 'CREATE') AS schema_create,
               has_table_privilege($1, 'public.business', 'SELECT') AS business_read,
               has_table_privilege($1, 'public.business', 'DELETE') AS business_delete,
               has_sequence_privilege($1, 'public.business_id_seq', 'USAGE') AS sequence_use,
               has_database_privilege($1, current_database(), 'CONNECT') AS connect,
               has_database_privilege($1, current_database(), 'TEMPORARY') AS temp,
               has_function_privilege($1, 'public.authority(text)', 'EXECUTE') AS controller_denied,
               has_function_privilege($2, 'public.authority(text)', 'EXECUTE') AS controller_allowed,
               has_function_privilege($1, 'public.authority(integer)', 'EXECUTE') AS overload_allowed,
               has_function_privilege($2, 'public.disable_public()', 'EXECUTE') AS revoke_only
      `, [roles.runtime, roles.controller]);
      assert.deepEqual(rows, [{ exact_snapshot: 1, schema_usage: true, schema_create: false, business_read: true, business_delete: false, sequence_use: true, connect: true,
        temp: false, controller_denied: false, controller_allowed: true, overload_allowed: true, revoke_only: false }]);
      if (scope === 'cheques') {
        const { rows: columnGrants } = await db.query(`
          SELECT has_column_privilege($1, 'public.seller_goal_indicators', 'archivedById', 'UPDATE') AS archived_by,
                 has_column_privilege($1, 'public.seller_goals', 'version', 'UPDATE') AS version,
                 has_column_privilege($1, 'public.seller_goals', 'sellerId', 'UPDATE') AS seller_id,
                 has_table_privilege($1, 'public.seller_goals', 'UPDATE') AS table_update,
                 has_column_privilege($1, 'public.sales_team_goals', 'version', 'UPDATE') AS team_version,
                 has_column_privilege($1, 'public.sales_team_goals', 'archivedAt', 'UPDATE') AS team_archived_at,
                 has_column_privilege($1, 'public.sales_team_goals', 'name', 'UPDATE') AS team_name,
                 has_table_privilege($1, 'public.sales_team_goals', 'UPDATE') AS team_table_update
        `, [roles.runtime]);
        assert.deepEqual(columnGrants, [{ archived_by: true, version: true, seller_id: false, table_update: false,
          team_version: true, team_archived_at: true, team_name: false, team_table_update: false }]);
      }
      if (withSepidar) {
        const { rows: access } = await db.query(`
          SELECT has_function_privilege($1, $3, 'EXECUTE') AS controller_can_enroll,
            has_function_privilege($2, $3, 'EXECUTE') AS runtime_can_enroll,
            has_function_privilege($2, $4, 'EXECUTE') AS runtime_can_check,
            has_table_privilege($1, 'public.sepidar_customer_opening_admissions', 'SELECT') AS controller_can_read_admissions
        `, [sepidar, roles.runtime, openingRegister, openingRead]);
        assert.deepEqual(access, [{ controller_can_enroll: true, runtime_can_enroll: false, runtime_can_check: true,
          controller_can_read_admissions: false }]);
      }
    } finally { await db.end(); }
    await promoteProtectedDatabaseStage(urlFor(target), stage, safety);
    await verifyPromotedProtectedDatabaseRoles(urlFor(target), roles, captured, source);
    if (withSepidar) {
      const broadened = structuredClone(captured);
      const gate = broadened.objects.find(object => object.name === 'sepidar_customer_opening_register_manifest')!;
      gate.grants.push({ grantee: roles.runtime, privilege: 'EXECUTE', grantable: false, grantor: captured.control });
      await assert.rejects(verifyPromotedProtectedDatabaseRoles(urlFor(target), roles, broadened, source), /promoted ACLs/);
    }
    const drifted = structuredClone(captured);
    drifted.roles[0].connectionLimit = 5;
    await assert.rejects(verifyPromotedProtectedDatabaseRoles(urlFor(target), roles, drifted, source), /promoted role checkpoint identity/);
    runtimeUrl.pathname = `/${target}`;
    const promoted = new Client({ connectionString: runtimeUrl.toString() });
    await promoted.connect();
    try {
      assert.deepEqual((await promoted.query('SELECT id FROM public.business')).rows, [{ id: 1 }]);
      await assert.rejects(promoted.query("SELECT public.authority('denied'::text)"), { code: '42501' });
    } finally { await promoted.end(); }
    const driftedClient = new Client({ connectionString: urlFor(target) });
    await driftedClient.connect();
    try {
      await driftedClient.query(`GRANT DELETE ON public.business TO ${roles.runtime}`);
      await assert.rejects(verifyPromotedProtectedDatabaseRoles(urlFor(target), roles, captured, source), /promoted ACLs/);
    } finally { await driftedClient.end(); }
    runtimeUrl.pathname = `/${safety}`;
    const privateSafety = new Client({ connectionString: runtimeUrl.toString() });
    try {
      await assert.rejects(privateSafety.connect(), { code: '53300' });
    } finally { await privateSafety.end(); }
  } finally {
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${safety} WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS ${stage} WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS ${source} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${roles.runtime}, ${roles.controller}`);
      if (testOwnsSepidarRole) await admin.query(`DROP ROLE ${sepidar}`);
    } finally { await admin.end(); }
  }
});
