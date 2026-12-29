import { directMaintenance, directDeploymentReceipt } from './directMaintenanceCatalog';
import type { ProtectedCatalogRestore } from './protectedCatalogPortability';
import fs from 'node:fs/promises';
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { readDeploymentMaintenance } from './deploymentMaintenance';
import { readCanonicalCheckpointMetadata, checkpointMetadataTransport } from './deploymentCheckpointMetadataIdentity';
import { assertRemoteCheckpointFingerprint } from './deploymentCheckpointStorage';
import { validateDeploymentHostJournal } from './deploymentHostJournal';
import { nativePostgresCliConnection } from './nativePostgresCli';
import { sha256File } from './recoveryCrypto';

type RoleSplit = { runtime: string; controller: string };
const sepidarController = 'sabalan_sepidar_opening_controller';
const sepidarRoutines = new Map([
  ['sepidar_customer_opening_lock', 'text, text, text'],
  ['sepidar_customer_opening_register_manifest', 'text, text, text, text, text'],
  ['sepidar_customer_opening_runtime_admitted', 'text, text, text, text, text, timestamp with time zone, text, text, text, text, text, text'],
]);
const chequeRoutines = new Map([
  ['sepidar_cheque_batch_register', 'text, text, text, text, text'],
  ['sepidar_opening_cheques_runtime_admitted', 'text, text, text, text'],
]);
const sepidarRuntimeRoutines = new Set(['sepidar_customer_opening_runtime_admitted', 'sepidar_opening_cheques_runtime_admitted']);
const sepidarRoutineArguments = (name: string) => sepidarRoutines.get(name) ?? chequeRoutines.get(name);
const sepidarRolePrivileges = (kind: string, name: string, args: string, securityDefiner: boolean) => {
  if (kind === 'DATABASE' && name === '') return ['CONNECT'];
  if (kind === 'SCHEMA' && name === 'public') return ['USAGE'];
  if (kind === 'FUNCTION' && !sepidarRuntimeRoutines.has(name) && sepidarRoutineArguments(name) === args && securityDefiner) return ['EXECUTE'];
  return [];
};
type Client = {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: any[] }>;
};

const { Client } = require('pg') as { Client: new (config: {
  connectionString: string; connectionTimeoutMillis: number;
}) => Client };

export { PROTECTED_DATABASE_ROLE_COMPONENT } from './deploymentCheckpointPolicy';

const privileges = {
  DATABASE: ['CONNECT', 'CREATE', 'TEMPORARY'],
  SCHEMA: ['CREATE', 'USAGE'],
  TABLE: ['DELETE', 'INSERT', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'],
  COLUMN: ['UPDATE'],
  SEQUENCE: ['SELECT', 'UPDATE', 'USAGE'],
  FUNCTION: ['EXECUTE'],
  PROCEDURE: ['EXECUTE'],
} as const;

type Kind = keyof typeof privileges;
type Grant = { grantee: string; privilege: string; grantable: boolean; grantor: string };
type ObjectAcl = { kind: Kind; name: string; arguments: string; owner: string; securityDefiner: boolean; grants: Grant[] };
type CatalogAcl = ObjectAcl & { target: string };
type RoleAttributes = { name: string; login: boolean; connectionLimit: number; validUntil: string | null };
export type RoleSnapshot = {
  version: 1;
  sourceDatabase: string;
  control: string;
  roles: RoleAttributes[];
  objects: ObjectAcl[];
};

const fail = (reason: string): never => {
  throw Object.assign(new Error(reason), { code: 'PROTECTED_DATABASE_ROLE_RECOVERY_REJECTED' });
};

const quoteIdentifier = (name: string) => '"' + name.replace(/"/g, '""') + '"';
const objectIdentity = (object: ObjectAcl) => JSON.stringify([object.kind, object.name, object.arguments]);
const byText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const sellerGoalColumns = new Map([
  ['seller_goal_indicators', ['archivedAt', 'archivedById', 'version']],
  ['seller_goals', ['archivedAt', 'version']],
  ['sales_team_goals', ['archivedAt', 'version']],
]);
const protectedColumnValues = [...sellerGoalColumns].flatMap(([table, columns]) =>
  columns.map(column => `('${table}', '${column}')`)).join(', ');

const aclCatalog = `
  WITH objects AS (
    SELECT 'DATABASE' AS kind, '' AS name, '' AS arguments,
      format('%I', datname) AS target, datdba AS owner, 'd'::"char" AS code, datacl AS acl, false AS security_definer
    FROM pg_database WHERE datname = current_database()
    UNION ALL
    SELECT 'SCHEMA', nspname, '', format('%I', nspname), nspowner, 'n', nspacl, false
    FROM pg_namespace WHERE nspname = 'public'
    UNION ALL
    SELECT CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
      c.relname, '', format('%I.%I', 'public', c.relname), c.relowner,
      CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relacl, false
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    UNION ALL
    SELECT 'COLUMN', c.relname, a.attname, format('%I.%I', 'public', c.relname), c.relowner,
      'c'::"char", a.attacl, false
    FROM (VALUES ${protectedColumnValues}) AS reviewed(relation, column_name)
    JOIN pg_class c ON c.relname = reviewed.relation
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = reviewed.column_name
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT CASE WHEN p.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
      p.proname, oidvectortypes(p.proargtypes), format('%I.%I(%s)', 'public', p.proname, oidvectortypes(p.proargtypes)),
      p.proowner, 'f', p.proacl, p.prosecdef
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  )
  SELECT kind, name, arguments, target, pg_get_userbyid(owner) AS owner, security_definer AS "securityDefiner",
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'grantee', CASE WHEN a.grantee = 0 THEN '' ELSE pg_get_userbyid(a.grantee) END,
        'privilege', a.privilege_type, 'grantable', a.is_grantable, 'grantor', pg_get_userbyid(a.grantor)))
      FROM aclexplode(CASE WHEN kind = 'COLUMN' THEN acl ELSE COALESCE(acl, acldefault(code, owner)) END) a
    ), '[]'::jsonb) AS grants
  FROM objects
`;

async function withTransaction<T>(databaseUrl: string, mode: 'READ ONLY' | 'READ WRITE', work: (client: Client) => Promise<T>): Promise<T> {
  const target = nativePostgresCliConnection(databaseUrl);
  const url = new URL(target.url);
  url.password = encodeURIComponent(target.environment.PGPASSWORD);
  const client = new Client({
    connectionString: url.toString(), connectionTimeoutMillis: 10000,
  });
  try {
    await client.connect();
    await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ ${mode}`);
    await client.query("SET LOCAL search_path = pg_catalog; SET LOCAL TIME ZONE 'UTC'");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end();
  }
}

async function readIdentity(client: Client, roles: RoleSplit, requireRuntimeLogin = true, verifyHistoricalAbsence = false) {
  const { rows: [identity] } = await client.query(`
    SELECT current_database() AS database, session_user AS control,
      current_user = session_user AND r.rolsuper AND r.rolcanlogin AND d.datdba = r.oid AS admitted,
      d.datconnlimit AS "connectionLimit"
    FROM pg_roles r CROSS JOIN pg_database d
    WHERE r.rolname = session_user AND d.datname = current_database()
  `);
  if (!identity?.admitted || roles.runtime === roles.controller || [roles.runtime, roles.controller].includes(identity.control)) {
    fail('The protected recovery connection does not own the database under its authenticated control role.');
  }
  // A retired Sepidar enrollment login has an explicit expiry. For a passwordless
  // NOLOGIN role this is equivalent to the original migration's unset expiry.
  const { rows: attributes } = await client.query(`
    WITH sepidar_schema AS (
      SELECT EXISTS (SELECT FROM pg_catalog.pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($4::text[])) AS present
    )
    SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolconnlimit AS "connectionLimit",
      CASE
        WHEN r.rolname = $3 AND NOT r.rolcanlogin AND auth.rolpassword IS NULL
          AND r.rolvaliduntil = '-infinity'::timestamptz THEN NULL
        ELSE r.rolvaliduntil::text
      END AS "validUntil",
      sepidar_schema.present AS "hasSepidar",
      NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
      AND r.rolconfig IS NULL AND (r.rolcanlogin OR auth.rolpassword IS NULL)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid OR roleid = r.oid)
      AND NOT EXISTS (
        SELECT FROM pg_shdepend
        WHERE refclassid = 'pg_authid'::regclass AND refobjid = r.oid AND deptype = 'o'
      )
      AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = r.oid) AS restricted
    FROM pg_roles r JOIN pg_authid auth USING (oid) CROSS JOIN sepidar_schema
    WHERE r.rolname IN ($1, $2) OR (sepidar_schema.present AND r.rolname = $3)
  `, [roles.runtime, roles.controller, sepidarController, [...sepidarRoutines.keys()]]);
  if ((!verifyHistoricalAbsence && attributes.length !== (attributes[0]?.hasSepidar ? 3 : 2)) || attributes.some(role => !role.restricted
    || (role.name === 'sabalan_application_runtime' && requireRuntimeLogin && !role.login))) {
    fail('The protected database roles are missing or have unsupported attributes or memberships.');
  }
  const roleAttributes: RoleAttributes[] = attributes.map(({ name, login, connectionLimit, validUntil }) => ({ name, login, connectionLimit, validUntil }));
  roleAttributes.sort((a, b) => byText(a.name, b.name));
  return { database: identity.database as string, control: identity.control as string, connectionLimit: identity.connectionLimit as number,
    roles: roleAttributes, hasSepidar: Boolean(attributes[0]?.hasSepidar) };
}

async function readCatalog(client: Client): Promise<CatalogAcl[]> {
  const { rows: [unsupported] } = await client.query(`
    WITH protected_columns(relation, column_name) AS (VALUES ${protectedColumnValues})
    SELECT EXISTS(SELECT FROM pg_default_acl)
      OR EXISTS(SELECT FROM pg_attribute a JOIN pg_class c ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL
          AND NOT EXISTS (SELECT FROM protected_columns reviewed
            WHERE c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
              AND reviewed.relation = c.relname AND reviewed.column_name = a.attname))
      OR EXISTS(SELECT FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typacl IS NOT NULL)
      OR EXISTS(SELECT FROM pg_largeobject_metadata)
      OR EXISTS(SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public', 'information_schema'))
      AS present
  `);
  if (unsupported.present) fail('The protected database contains ACL objects outside the supported role contract.');
  const { rows } = await client.query(aclCatalog);
  return (rows as CatalogAcl[]).sort((a, b) => byText(objectIdentity(a), objectIdentity(b)));
}

const isKind = (value: string): value is Kind => Object.prototype.hasOwnProperty.call(privileges, value);

function canonicalObjects(objects: ObjectAcl[], control: string, roles: RoleSplit, dormantPrincipals?: ReadonlySet<string>): ObjectAcl[] {
  if (!Array.isArray(objects)) return fail('Protected role recovery requires a catalog ACL snapshot.');
  const identities = new Set<string>();
  return objects.map(({ kind, name, arguments: argumentTypes, owner, securityDefiner, grants }) => {
    if (!isKind(kind) || typeof name !== 'string' || typeof argumentTypes !== 'string' || typeof securityDefiner !== 'boolean'
      || (owner !== control && !(kind === 'SCHEMA' && name === 'public' && owner === 'pg_database_owner'))
      || (kind === 'COLUMN' && (securityDefiner || !sellerGoalColumns.get(name)?.includes(argumentTypes)))
      || !Array.isArray(grants)) return fail('An ACL object has unsupported identity or ownership.');
    const grantees = new Set([owner, '']);
    for (const role of [roles.runtime, roles.controller]) {
      if (!dormantPrincipals || dormantPrincipals.has(role)) grantees.add(role);
    }
    if ((!dormantPrincipals || dormantPrincipals.has(sepidarController))
      && sepidarRolePrivileges(kind, name, argumentTypes, securityDefiner).length) grantees.add(sepidarController);
    const validPrivileges: readonly string[] = privileges[kind];
    const id = objectIdentity({ kind, name, arguments: argumentTypes } as ObjectAcl);
    if (identities.has(id)) return fail('The ACL snapshot contains a duplicate object.');
    identities.add(id);
    const grantIds = new Set<string>();
    const canonicalGrants = grants.map(({ grantee, privilege, grantable, grantor }) => {
      const grantId = JSON.stringify([grantee, privilege]);
      if (grantor !== owner || !grantees.has(grantee) || !validPrivileges.includes(privilege)
        || grantable !== false || grantIds.has(grantId)) return fail('An ACL grant is outside the protected role contract.');
      grantIds.add(grantId);
      return { grantee, privilege, grantable, grantor };
    }).sort((a, b) => byText(JSON.stringify(a), JSON.stringify(b)));
    return { kind, name, arguments: argumentTypes, owner, securityDefiner, grants: canonicalGrants };
  }).sort((a, b) => byText(objectIdentity(a), objectIdentity(b)));
}

const customerChequeRuntimeRoutines = new Set([
  'customer_cheque_receipt_runtime_admitted', 'customer_cheque_lifecycle_runtime_admitted',
]);
const customerChequeScopeRoutine = 'customer_cheque_scope_runtime_admitted';

function assertRestrictedAccess(catalog: ObjectAcl[], roles: RoleSplit) {
  const protectedTables = new Set(['_prisma_migrations', 'deployment_operations',
    'customer_allocation_release_control', 'customer_allocation_release_audit',
    'sepidar_customer_opening_manifests', 'sepidar_customer_opening_admissions', 'sepidar_cheque_batch_admissions']);
  const openingRoutines = catalog.filter(object => sepidarRoutines.has(object.name));
  if (openingRoutines.length && (openingRoutines.length !== sepidarRoutines.size
    || new Set(openingRoutines.map(object => object.name)).size !== sepidarRoutines.size)) {
    fail('The protected Sepidar opening routine set is incomplete.');
  }
  const chequeBatch = catalog.some(object => object.kind === 'TABLE' && object.name === 'sepidar_cheque_batch_admissions');
  const chequeFunctions = catalog.filter(object => chequeRoutines.has(object.name) && object.securityDefiner);
  if ((chequeBatch && (chequeFunctions.length !== chequeRoutines.size
    || new Set(chequeFunctions.map(object => object.name)).size !== chequeRoutines.size)) || (!chequeBatch && chequeFunctions.length)) {
    fail('The protected Sepidar cheque routine set is incomplete.');
  }
  const customerChequeFunctions = catalog.filter(object =>
    customerChequeRuntimeRoutines.has(object.name) || object.name === customerChequeScopeRoutine);
  if (customerChequeFunctions.length && (customerChequeFunctions.length !== 3
    || new Set(customerChequeFunctions.map(object => object.name)).size !== 3)) {
    fail('The protected customer cheque routine set is incomplete.');
  }
  for (const object of catalog) {
    if (object.kind === 'COLUMN' && (object.grants.length !== 1 || object.grants.some(grant =>
      grant.grantee !== roles.runtime || grant.privilege !== 'UPDATE' || grant.grantable || grant.grantor !== object.owner))) {
      fail('The sales goals column grants differ from the reviewed capability.');
    }
    const sepidarRoutine = chequeBatch ? sepidarRoutineArguments(object.name) : sepidarRoutines.get(object.name);
    const openingRuntimeCheck = sepidarRuntimeRoutines.has(object.name);
    const customerChequeRuntimeCheck = customerChequeRuntimeRoutines.has(object.name);
    if (customerChequeRuntimeCheck || object.name === customerChequeScopeRoutine) {
      const external = object.grants.filter(grant => grant.grantee !== object.owner);
      if (object.kind !== 'FUNCTION'
        || object.arguments !== (customerChequeRuntimeCheck ? 'text, text' : 'text, text, text')
        || object.securityDefiner !== customerChequeRuntimeCheck
        || external.length !== (customerChequeRuntimeCheck ? 1 : 0)
        || external.some(grant => grant.grantee !== roles.runtime || grant.privilege !== 'EXECUTE' || grant.grantable)) {
        fail('The protected customer cheque grants differ from the reviewed capability.');
      }
    }
    if (sepidarRoutine) {
      const external = object.grants.filter(grant => grant.grantee !== object.owner);
      const principal = openingRuntimeCheck ? roles.runtime : sepidarController;
      if (object.kind !== 'FUNCTION' || object.arguments !== sepidarRoutine || !object.securityDefiner
        || external.length !== 1 || external[0].grantee !== principal || external[0].privilege !== 'EXECUTE'
        || external[0].grantable || external[0].grantor !== object.owner) {
        fail('The protected Sepidar opening grants differ from the reviewed capability.');
      }
    }
    for (const grant of object.grants) {
      const runtimeAccess = [roles.runtime, ''].includes(grant.grantee);
      const controllerAccess = [roles.controller, ''].includes(grant.grantee);
      if (((object.kind === 'DATABASE' || object.kind === 'SCHEMA') && grant.privilege === 'CREATE'
          && (runtimeAccess || controllerAccess))
        || (object.kind === 'TABLE' && protectedTables.has(object.name) && (runtimeAccess || controllerAccess))
        || (grant.grantee === sepidarController && (!openingRoutines.length
          || !sepidarRolePrivileges(object.kind, object.name, object.arguments, object.securityDefiner).includes(grant.privilege)))
        || (object.securityDefiner && (grant.grantee === ''
          || (grant.grantee === roles.runtime && !openingRuntimeCheck && !customerChequeRuntimeCheck
            && !(object.name === 'customer_allocation_runtime_admitted' && object.arguments === 'text, text'))))) {
        fail('The protected ACLs would expose database control authority to a restricted role.');
      }
    }
  }
}

const firstSplitRoles = { runtime: 'sabalan_application_runtime', controller: 'sabalan_allocation_controller' };
const firstSplitForbiddenTables = new Set(['_prisma_migrations', 'deployment_operations',
  'customer_allocation_release_control', 'customer_allocation_release_audit',
  'shipment_statement_migration_evidence', 'shipment_statement_migration_manifests', 'shipment_statement_migration_runs',
  'historical_movement_buyer_confirmations',
  'sepidar_customer_opening_manifests', 'sepidar_customer_opening_admissions', 'sepidar_cheque_batch_admissions']);

function firstSplitPrivilege(object: Pick<ObjectAcl, 'kind' | 'name'>, privilege: string) {
  switch (object.kind) {
    case 'DATABASE': return privilege === 'CONNECT';
    case 'SCHEMA': return object.name === 'public' && privilege === 'USAGE';
    case 'SEQUENCE': return object.name !== 'customer_allocation_release_audit_id_seq' && privilege === 'USAGE';
    case 'TABLE': return !firstSplitForbiddenTables.has(object.name) && ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(privilege);
    default: return false;
  }
}

type CutoverCatalogReceipt = { format: string; migrationCount: number; objects: ObjectAcl[]; roleFlags: RoleAttributes[] };

/**
 * Apply only the exact ACL delta in the transaction owned by the first-split
 * deployment controller. The caller owns the checkpoint and lease fence.
 */
export async function changeDormantFirstSplitRuntimeGrants(
  client: Client, before: CutoverCatalogReceipt, staged: CutoverCatalogReceipt, action: 'stage' | 'restore',
  runtimeActivated = false,
) {
  // The first-split receipts were captured with public types visible.
  await client.query('SET LOCAL search_path = pg_catalog, public');
  const identity = await readIdentity(client, firstSplitRoles, false);
  const withoutTestLogin = staged.roleFlags.map(role => role.name === firstSplitRoles.runtime ? { ...role, login: false } : role);
  const expectedRoles = runtimeActivated ? staged.roleFlags : before.roleFlags;
  if (identity.connectionLimit !== -1 || identity.roles.length !== 3
    || !isDeepStrictEqual(identity.roles, expectedRoles.map(({ name, login, connectionLimit, validUntil }) =>
      ({ name, login, connectionLimit, validUntil })))
    || !isDeepStrictEqual(withoutTestLogin, before.roleFlags)
    || !staged.roleFlags.some(role => role.name === firstSplitRoles.runtime && role.login)) {
    return fail('The first split requires its original dormant, restricted database roles.');
  }
  const baseFormat = 'sabalan-role-rehearsal-read-only-prod-catalog/v1';
  if (before.format !== baseFormat || staged.format !== baseFormat
    || !Number.isSafeInteger(before.migrationCount) || before.migrationCount < 1
    || before.migrationCount !== staged.migrationCount
    || !['stage', 'restore'].includes(action)) return fail('Invalid first-split ACL receipts.');

  const catalog = await readCatalog(client);
  const current = canonicalObjects(catalog, identity.control, firstSplitRoles);
  const previous = canonicalObjects(before.objects, identity.control, firstSplitRoles);
  const proposed = canonicalObjects(staged.objects, identity.control, firstSplitRoles);
  if (previous.length !== catalog.length || proposed.length !== catalog.length) {
    return fail('The live first-split catalog object count differs from the rehearsal.');
  }
  assertRestrictedAccess(previous, firstSplitRoles);
  assertRestrictedAccess(proposed, firstSplitRoles);
  const expectedPreimage = action === 'stage' ? previous : proposed;
  const expectedResult = action === 'stage' ? proposed : previous;
  const alreadyApplied = isDeepStrictEqual(current, expectedResult);
  if (!alreadyApplied && !isDeepStrictEqual(current, expectedPreimage)) return fail('The live first-split ACL preimage differs from the rehearsal.');

  const statements: string[] = [];
  for (let i = 0; i < catalog.length; i++) {
    const { grants: oldGrants, ...oldObject } = previous[i];
    const { grants: newGrants, ...newObject } = proposed[i];
    if (!isDeepStrictEqual(oldObject, newObject) || oldGrants.some(old => !newGrants.some(grant => isDeepStrictEqual(grant, old)))) {
      return fail('A first-split ACL plan cannot remove grants or change catalog objects.');
    }
    const extras = newGrants.filter(grant => !oldGrants.some(old => isDeepStrictEqual(grant, old)));
    for (const grant of extras) {
      if (grant.grantee !== firstSplitRoles.runtime || !firstSplitPrivilege(newObject, grant.privilege)) {
        return fail('A first-split ACL change is outside the runtime capability.');
      }
      const command = action === 'stage' ? 'GRANT' : 'REVOKE';
      const direction = action === 'stage' ? 'TO' : 'FROM';
      statements.push(`${command} ${grant.privilege} ON ${catalog[i].kind} ${catalog[i].target} ${direction} ${quoteIdentifier(firstSplitRoles.runtime)}`);
    }
  }
  if (!alreadyApplied && statements.length) await client.query(statements.join(';\n'));
  const verified = canonicalObjects(await readCatalog(client), identity.control, firstSplitRoles);
  if (!isDeepStrictEqual(verified, expectedResult)) return fail('The first-split ACL result differs from the rehearsal.');
  return { alreadyApplied, grants: statements.length };
}

const firstSplitPurpose = 'first-database-role-cutover';
const sha256Pattern = /^[a-f0-9]{64}$/;
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

const firstSplitVerifierPattern = /^SCRAM-SHA-256\$4096:([A-Za-z0-9+/]{22}==)\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/;

export function firstSplitCredentialVerifier(password: Buffer, salt: Buffer) {
  const encoded = password.toString('ascii');
  if (password.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(encoded)
    || !Buffer.from(Buffer.from(encoded, 'base64url').toString('base64url')).equals(password) || salt.length !== 16) {
    return fail('The first-split credential is invalid.');
  }
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  try {
    const stored = createHash('sha256').update(clientKey).digest('base64');
    const server = createHmac('sha256', salted).update('Server Key').digest('base64');
    return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${server}`;
  } finally {
    salted.fill(0);
    clientKey.fill(0);
  }
}

async function proveFirstSplitCredential(databaseUrl: string, credential: Buffer) {
  const url = new URL(nativePostgresCliConnection(databaseUrl).url);
  url.username = firstSplitRoles.runtime;
  url.searchParams.set('application_name', 'sabalan-first-role-login-proof');
  url.password = randomBytes(32).toString('base64url');
  try {
    await withTransaction(url.toString(), 'READ ONLY', async () => {});
    return fail('PostgreSQL accepted an unowned first-split credential.');
  } catch (error: any) {
    if (error?.code !== '28P01') return fail('PostgreSQL did not deny the unowned runtime credential as expected.');
  }
  url.password = credential.toString('ascii');
  try {
    await withTransaction(url.toString(), 'READ ONLY', async client => {
      const { rows: [proof] } = await client.query(`
        SELECT session_user = $1 AND current_user = session_user
          AND has_table_privilege('public.accounting_parties', 'SELECT')
          AND NOT has_table_privilege('public._prisma_migrations', 'SELECT')
          AND NOT has_table_privilege('public.deployment_operations', 'SELECT')
          AND NOT has_table_privilege('public.sepidar_customer_opening_admissions', 'SELECT') AS admitted
      `, [firstSplitRoles.runtime]);
      if (!proof?.admitted) return fail('The runtime did not pass its committed access proof.');
    });
  } catch {
    return fail('The runtime did not pass its committed access proof.');
  }
}

async function verifyFirstSplitMigrations(client: Client, expectedDigest: string, count: number) {
  const directory = path.resolve(__dirname, '../../prisma/migrations');
  const names = (await fs.readdir(directory, { withFileTypes: true }))
    .filter(item => item.isDirectory()).map(item => item.name).sort();
  if (names.length !== count || names.some(name => !/^\d+_[A-Za-z0-9_]+$/.test(name))) {
    return fail('The first-split migration source is incomplete.');
  }
  const source = Object.fromEntries(await Promise.all(names.map(async name =>
    [name, sha256(await fs.readFile(path.join(directory, name, 'migration.sql')))])));
  const { rows } = await client.query(`
    SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL
  `);
  if (sha256(JSON.stringify(source)) !== expectedDigest || rows.length !== count
    || new Set(rows.map(row => row.name)).size !== count
    || rows.some(row => !row.finished || source[row.name] !== row.checksum)) {
    return fail('The first-split migration ledger differs from the pinned source.');
  }
}

/** Used only by the dedicated protected cutover owner after a verified checkpoint. */
export async function changeOwnedFirstSplitRuntimeGrants(input: {
  action: 'stage' | 'activate' | 'restore'; databaseUrl: string; credential?: Buffer;
  coordinationDir: string; reportDir: string; remoteRoot?: string;
  beforeBytes: Buffer; stagedBytes: Buffer;
}) {
  const phase = input.action === 'restore' ? 'ROLLBACK_STARTED' : 'MUTATION_STARTED';
  const reportPath = path.join(input.reportDir, 'active-deployment-session.json');
  const session = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  const binding = session.firstRoleCutover;
  const token = process.env.DEPLOYMENT_LEASE_TOKEN;
  if (!['stage', 'activate', 'restore'].includes(input.action)
    || (input.action === 'activate') !== Boolean(input.credential) || process.env.BACKEND_RUNTIME_ROLE !== 'control'
    || !sha256Pattern.test(token || '') || session.leaseToken !== token
    || session.deploymentId !== process.env.DEPLOYMENT_ID || session.releaseId !== process.env.DEPLOYMENT_RELEASE_ID
    || session.controlImage !== process.env.DEPLOYMENT_CONTROL_IMAGE
    || !/^sha256:[a-f0-9]{64}$/.test(session.controlImage ?? '') || !/^[a-f0-9]{40}$/.test(session.targetCommit ?? '')
    || session.purpose !== firstSplitPurpose || session.bootstrap !== false || session.phase !== phase
    || !binding || !sha256Pattern.test(binding.migrationSha256 ?? '')
    || !isDeepStrictEqual(Object.keys(binding).sort(), ['afterEnvironmentSha256', 'beforeEnvironmentSha256', 'beforeSha256', 'migrationSha256', 'stagedSha256'])
    || ![binding.beforeEnvironmentSha256, binding.afterEnvironmentSha256].every(hash => sha256Pattern.test(hash ?? ''))
    || binding.beforeEnvironmentSha256 === binding.afterEnvironmentSha256
    || binding.beforeSha256 !== sha256(input.beforeBytes) || binding.stagedSha256 !== sha256(input.stagedBytes)) {
    return fail('The first split requires its dedicated session and rehearsed ACL evidence.');
  }
  const assertMarker = async () => {
    const marker = await readDeploymentMaintenance(input.coordinationDir);
    if (marker?.deploymentId !== session.deploymentId || marker?.releaseId !== session.releaseId) {
      return fail('The first-split maintenance marker changed.');
    }
  };
  await assertMarker();
  const journal = await validateDeploymentHostJournal(path.join(input.reportDir, 'active-deployment.jsonl'));
  const markerIndex = journal.findIndex(entry => entry.event === 'maintenance-activated');
  const requiredPhases = ['SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED',
    ...(input.action === 'restore' ? ['ROLLBACK_STARTED'] : [])];
  if (markerIndex < 0 || journal.some(entry => entry.deploymentId !== session.deploymentId)
    || journal[0]?.event !== 'deployment-prepared' || !isDeepStrictEqual(journal[0].details?.firstRoleCutover, binding)
    || !isDeepStrictEqual(journal.slice(markerIndex + 1)
      .filter(entry => entry.event === 'phase-transition' && requiredPhases.includes(entry.phase))
      .map(entry => entry.phase), requiredPhases)) return fail('The first-split journal does not prove the maintenance boundary.');

  try {
    await fs.lstat(path.join(input.reportDir, 'first-role-cutover-open-intent.json'));
    return fail('The first split may have reopened public traffic.');
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const checkpoint = readCanonicalCheckpointMetadata(JSON.parse(await fs.readFile(
    path.join(input.coordinationDir, 'deployment-checkpoint.json'), 'utf8')));
  const verified = checkpoint.metadata;
  if (verified.deploymentId !== session.deploymentId || verified.releaseId !== session.releaseId
    || verified.targetCommit !== session.targetCommit || verified.captureMethod !== 'PROTECTED_MAINTENANCE_COMPLETE'
    || verified.localVerified !== true || verified.remoteVerified !== true || verified.localRestoreVerified !== true
    || verified.manifestReadable !== true || !verified.sourceDatabase || !path.isAbsolute(verified.localPath ?? '')
    || !sha256Pattern.test(verified.checksum ?? '')) return fail('The first split requires its verified checkpoint.');
  const archive = await fs.lstat(verified.localPath);
  if (!archive.isFile() || archive.size !== verified.size || await sha256File(verified.localPath) !== verified.checksum) {
    return fail('The first-split local checkpoint archive changed.');
  }
  if (input.action !== 'restore') {
    if (!input.remoteRoot || !path.isAbsolute(input.remoteRoot) || !path.isAbsolute(verified.remotePath ?? '')
      || !path.resolve(verified.remotePath).startsWith(path.resolve(input.remoteRoot) + path.sep)) {
      return fail('The first-split checkpoint is outside the verified remote mount.');
    }
    await assertRemoteCheckpointFingerprint(verified.remotePath, verified.remoteFingerprint);
    const remote = readCanonicalCheckpointMetadata(JSON.parse(await fs.readFile(verified.remotePath + '.json', 'utf8')));
    if (remote.sha256 !== checkpoint.sha256) return fail('The first-split remote checkpoint receipt changed.');
  }

  const before = JSON.parse(input.beforeBytes.toString('utf8')) as CutoverCatalogReceipt;
  const staged = JSON.parse(input.stagedBytes.toString('utf8')) as CutoverCatalogReceipt;
  const transition = await withTransaction(input.databaseUrl, 'READ WRITE', async client => {
    await client.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '30s'");
    const { rows } = await client.query(`
      SELECT "checkpointJson" AS checkpoint, "reportJson"->'firstRoleCutoverAcl' AS receipt
      FROM public.deployment_operations
      WHERE "activeKey" = 'production' AND id = $1 AND "releaseId" = $2 AND "targetCommit" = $3
        AND owner = $4 AND phase = $5 AND "leaseToken" = $6 AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
      FOR UPDATE
    `, [session.deploymentId, session.releaseId, session.targetCommit, session.owner, phase, token]);
    if (rows.length !== 1 || !rows[0].checkpoint
      || checkpointMetadataTransport(rows[0].checkpoint).canonicalMetadataSha256 !== checkpoint.sha256) {
      return fail('The first-split lease or its bound checkpoint has changed.');
    }
    const { rows: [database] } = await client.query(`
      SELECT current_database() AS name, (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS oid,
        (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
        NOT EXISTS (SELECT FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
          AND (datname = current_database() OR usename IN ($1, $2, $3)))
        AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database = current_database()) AS drained,
        EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
            AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
            AND a.datname = 'postgres' AND a.application_name = $4) AS advisory
    `, [firstSplitRoles.runtime, firstSplitRoles.controller, sepidarController, `sabalan-lock-${session.deploymentId}`]);
    if (!database?.drained || !database.advisory || database.name !== verified.sourceDatabase.name || database.oid !== verified.sourceDatabase.oid
      || database.systemIdentifier !== verified.sourceDatabase.systemIdentifier) {
      return fail('The first-split database is not the drained checkpoint source.');
    }
    await verifyFirstSplitMigrations(client, binding.migrationSha256, before.migrationCount);
    const ownership = { checkpointSha256: verified.checksum, checkpointMetadataSha256: checkpoint.sha256, ...binding };
    const prior = rows[0].receipt;
    const owns = (action: 'stage' | 'activate') => prior?.action === action
      && Object.entries(ownership).every(([key, value]) => prior[key] === value);
    const { rows: [runtime] } = await client.query(`
      SELECT rolcanlogin AS login, rolpassword AS verifier FROM pg_authid WHERE rolname = $1
    `, [firstSplitRoles.runtime]);
    if (!runtime || (!runtime.login && runtime.verifier !== null)
      || (runtime.login && (!owns('activate') || !firstSplitVerifierPattern.test(runtime.verifier ?? '')
        || sha256(runtime.verifier) !== prior.verifierSha256))) return fail('The runtime credential is outside this cutover.');
    if (input.action === 'restore' && runtime.login) {
      await client.query(`ALTER ROLE ${quoteIdentifier(firstSplitRoles.runtime)} NOLOGIN PASSWORD NULL`);
    }
    const activate = input.credential;
    if (activate && ((!owns('stage') && !runtime.login)
      || activate.toString('ascii') === nativePostgresCliConnection(input.databaseUrl).environment.PGPASSWORD)) {
      return fail('Credential activation requires the staged cutover grants and a separate credential.');
    }
    const result = await changeDormantFirstSplitRuntimeGrants(client, before, staged,
      input.action === 'restore' ? 'restore' : 'stage', input.action === 'activate' && runtime.login);
    let verifierSha256: string | undefined;
    if (activate) {
      if (!result.alreadyApplied || prior.grants !== result.grants) return fail('The staged cutover grants have changed.');
      const salt = runtime.login ? Buffer.from(firstSplitVerifierPattern.exec(runtime.verifier)![1], 'base64') : randomBytes(16);
      const verifier = firstSplitCredentialVerifier(activate, salt);
      if (runtime.login && !timingSafeEqual(Buffer.from(verifier), Buffer.from(runtime.verifier))) {
        return fail('The runtime credential differs from the owned cutover.');
      }
      if (!runtime.login) {
        try {
          await client.query(`ALTER ROLE ${quoteIdentifier(firstSplitRoles.runtime)} LOGIN PASSWORD '${verifier}'`);
        } catch {
          return fail('PostgreSQL refused the protected runtime credential.');
        }
      }
      const { rows: [stored] } = await client.query(`
        SELECT rolcanlogin AS login, rolpassword AS verifier FROM pg_authid WHERE rolname = $1
      `, [firstSplitRoles.runtime]);
      if (!stored?.login || stored.verifier !== verifier) return fail('The runtime login did not match the cutover result.');
      verifierSha256 = sha256(verifier);
    }
    await assertMarker();
    const receipt = { action: input.action, grants: result.grants, ...ownership, ...(verifierSha256 ? { verifierSha256 } : {}) };
    const write = await client.query(`
      UPDATE public.deployment_operations
      SET "reportJson" = COALESCE("reportJson", '{}'::jsonb) || jsonb_build_object('firstRoleCutoverAcl', $2::jsonb)
      WHERE id = $1 AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
      RETURNING id
    `, [session.deploymentId, JSON.stringify(receipt)]);
    if (write.rows.length !== 1) return fail('The first-split lease expired before recording the ACL transition.');
    return { ...result, receipt };
  });
  if (input.credential) {
    await assertMarker();
    await proveFirstSplitCredential(input.databaseUrl, input.credential);
    await assertMarker();
  }
  return transition;
}

type RoleCheckpointMode = 'login' | 'dormant';

const firstManagedRoleHistory = { name: '20261021120000_attendance_effective_rest_windows',
  checksum: '5f01ad2761a2464e85ad1f4827e7613dda22db8a8f3d9112492aea4914fb4700' };
const dormantRoleHistory = [
  { role: 'sabalan_allocation_controller', name: '20261116133000_customer_allocation_controller_transition',
    checksum: '8f8389793094eb9ea72abb292a419e0ac547412c44559c6a2c03e00b06bc5cdc' },
  { role: 'sabalan_application_runtime', name: '20261117150000_customer_allocation_runtime_admission',
    checksum: 'bf469b3fa2d29be6f5bc3cfa5a34c0851a6f14ec546d9560039aa52cc682e0b4' },
  { role: sepidarController, name: '20261125112000_sepidar_customer_opening_admission',
    checksum: '0a2af7b9a23bb3cc59317a217e7a0ac70c5f1fb31d6d5874637e06238090d02c' },
];
type DormantRoleHistoryRow = { name: string; checksum: string; finished: boolean };

export function verifiedDormantPrincipals(present: readonly { name: string; login: boolean }[],
  history: readonly DormantRoleHistoryRow[], hasSepidar: boolean) {
  const allowed = new Set(present.map(role => role.name));
  const recorded = new Map(history.map(row => [row.name, row]));
  if (allowed.size !== present.length || recorded.size !== history.length
    || present.some(role => role.login || !dormantRoleHistory.some(reviewed => reviewed.role === role.name))) {
    fail('Dormant checkpoint roles must be the passwordless canonical roles.');
  }
  const genuineManagedPrefix = recorded.has(firstManagedRoleHistory.name);
  for (const reviewed of [firstManagedRoleHistory, ...dormantRoleHistory]) {
    const row = recorded.get(reviewed.name);
    if (row && (!row.finished || row.checksum !== reviewed.checksum)) fail('The dormant role migration history requires inspection.');
  }
  for (const reviewed of dormantRoleHistory) {
    const promised = recorded.has(reviewed.name) || (reviewed.role === sepidarController ? hasSepidar : !genuineManagedPrefix);
    if (promised && !allowed.has(reviewed.role)) fail('The managed prefix requires a missing dormant role.');
  }
  return allowed;
}

async function readCheckpointIdentity(client: Client, roles: RoleSplit, mode: RoleCheckpointMode) {
  const identity = await readIdentity(client, roles, mode === 'login', mode === 'dormant');
  if (mode === 'login') return { ...identity, dormantPrincipals: undefined };
  if (roles.runtime !== 'sabalan_application_runtime' || roles.controller !== 'sabalan_allocation_controller') {
    fail('Dormant checkpoint roles must be the passwordless canonical roles.');
  }
  const { rows: [table] } = await client.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
  const history: DormantRoleHistoryRow[] = table.present ? (await client.query(
    `SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished FROM public._prisma_migrations
      WHERE rolled_back_at IS NULL AND migration_name = ANY($1::text[])`,
    [[firstManagedRoleHistory.name, ...dormantRoleHistory.map(role => role.name)]])).rows : [];
  return { ...identity, dormantPrincipals: verifiedDormantPrincipals(identity.roles, history, identity.hasSepidar) };
}

// Private QA control image. Reuse the complete protected catalog reader on the
// caller's owner transaction so an unexpected post-image can still be rolled back.
export async function inspectSyntheticRoleSnapshot(client: Client): Promise<RoleSnapshot> {
  const identity = await readCheckpointIdentity(client, firstSplitRoles, 'login');
  if (identity.control !== 'sabalan_qa_control' || identity.database !== 'sabalanerp_qa_road_legacy'
    || identity.connectionLimit !== -1) return fail('Synthetic catalog owner mismatch.');
  const catalog = await readCatalog(client);
  assertRestrictedAccess(catalog, firstSplitRoles);
  return { version: 1, sourceDatabase: identity.database, control: identity.control, roles: identity.roles,
    objects: canonicalObjects(catalog, identity.control, firstSplitRoles) };
}

/** Capture a data-consistent ACL catalog while the caller dumps the exported snapshot. */
export function captureProtectedDatabaseRoles(databaseUrl: string, roles: RoleSplit, dump: (snapshotId: string) => Promise<void>,
  mode: RoleCheckpointMode = 'login') {
  return withTransaction(databaseUrl, 'READ ONLY', async client => {
    const identity = await readCheckpointIdentity(client, roles, mode);
    if (identity.connectionLimit !== -1) fail('The source database has a custom connection limit.');
    const catalog = await readCatalog(client);
    assertRestrictedAccess(catalog, roles);
    const objects = canonicalObjects(catalog, identity.control, roles, identity.dormantPrincipals);
    const { rows: [{ snapshot }] } = await client.query('SELECT pg_export_snapshot() AS snapshot');
    await dump(snapshot);
    return { version: 1, sourceDatabase: identity.database, control: identity.control, roles: identity.roles, objects } satisfies RoleSnapshot;
  });
}

const stageName = /^sabalan_(restore|checkpoint_verify)_[a-f0-9]{12}$/;

/** Construct statements only from validated ACL enums and the staged PostgreSQL catalog. */
export function applyProtectedDatabaseRoles(databaseUrl: string, roles: RoleSplit, snapshot: RoleSnapshot, expectedSource: string,
  mode: RoleCheckpointMode = 'login') {
  return withTransaction(databaseUrl, 'READ WRITE', async client => {
    const identity = await readCheckpointIdentity(client, roles, mode);
    if (snapshot?.version !== 1 || snapshot.sourceDatabase !== expectedSource
      || snapshot.sourceDatabase === identity.database || snapshot.control !== identity.control
      || !stageName.test(identity.database) || identity.connectionLimit !== 0
      || JSON.stringify(snapshot.roles) !== JSON.stringify(identity.roles)) {
      fail('The staged database does not match the protected role snapshot identity.');
    }
    const desired = canonicalObjects(snapshot.objects, identity.control, roles, identity.dormantPrincipals);
    const catalog = await readCatalog(client);
    const current = canonicalObjects(catalog, identity.control, roles, identity.dormantPrincipals);
    if (desired.length !== current.length) fail('The staged catalog differs from the protected database object set.');
    const statements: string[] = [];
    const columnStatements: string[] = [];
    const replacedTableGrants = new Set(current.flatMap((object, index) =>
      object.kind === 'TABLE' && JSON.stringify(object.grants) !== JSON.stringify(desired[index].grants)
        ? [object.name] : []));
    for (const [index, restored] of catalog.entries()) {
      const captured = desired[index];
      if (objectIdentity(captured) !== objectIdentity(restored) || captured.owner !== restored.owner
        || captured.securityDefiner !== restored.securityDefiner) {
        fail('The staged database object identity or ownership differs from the checkpoint.');
      }
      const isColumn = restored.kind === 'COLUMN';
      if (JSON.stringify(captured.grants) === JSON.stringify(current[index].grants)
        && !(isColumn && replacedTableGrants.has(restored.name))) continue;
      const column = isColumn ? ` (${quoteIdentifier(restored.arguments)})` : '';
      const target = `${isColumn ? 'TABLE' : restored.kind} ${restored.target}`;
      const changes = isColumn ? columnStatements : statements;
      const recipients = new Set([...captured.grants, ...current[index].grants].map(grant => grant.grantee));
      const granteeSql = (grantee: string) => grantee ? quoteIdentifier(grantee) : 'PUBLIC';
      for (const recipient of recipients) changes.push(`REVOKE ALL PRIVILEGES${column} ON ${target} FROM ${granteeSql(recipient)}`);
      for (const grant of captured.grants) changes.push(`GRANT ${grant.privilege}${column} ON ${target} TO ${granteeSql(grant.grantee)}`);
    }
    assertRestrictedAccess(catalog.map((object, index) => ({ ...object, grants: desired[index].grants })), roles);
    // PostgreSQL table revocations also clear grants on individual columns.
    statements.push(...columnStatements);
    if (statements.length) await client.query(statements.join(';\n'));
    const verified = await readCatalog(client);
    if (JSON.stringify(canonicalObjects(verified, identity.control, roles, identity.dormantPrincipals)) !== JSON.stringify(desired)) {
      fail('Staged role and object privileges did not verify against the checkpoint.');
    }
    assertRestrictedAccess(verified, roles);
  });
}

/** Verify the promoted database without modifying roles, ownership or grants. */
export function verifyPromotedProtectedDatabaseRoles(databaseUrl: string, roles: RoleSplit, snapshot: RoleSnapshot, expectedSource: string,
  mode: RoleCheckpointMode = 'login') {
  return withTransaction(databaseUrl, 'READ ONLY', async client => {
    const identity = await readCheckpointIdentity(client, roles, mode);
    if (snapshot?.version !== 1 || snapshot.sourceDatabase !== expectedSource || snapshot.control !== identity.control
      || identity.connectionLimit !== -1 || JSON.stringify(snapshot.roles) !== JSON.stringify(identity.roles)) {
      fail('The promoted role checkpoint identity differs from the archive.');
    }
    const catalog = await readCatalog(client);
    assertRestrictedAccess(catalog, roles);
    if (JSON.stringify(canonicalObjects(catalog, identity.control, roles, identity.dormantPrincipals))
      !== JSON.stringify(canonicalObjects(snapshot.objects, identity.control, roles, identity.dormantPrincipals))) {
      fail('The promoted ACLs differ from the protected checkpoint.');
    }
  });
}

/** The source remains fenced until the original native advisory owner has
 * observed this exact staged database and acknowledged the durable journal. */
async function nativeExchangeOwner(catalog: ProtectedCatalogRestore, staged: string, safety: string) {
  const operation = catalog.source.deploymentId;
  if (!/^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(operation)
    || operation !== process.env.DEPLOYMENT_ID || process.env.BACKEND_RUNTIME_ROLE !== 'control') {
    return fail('Native rollback operation mismatch.');
  }
  const directory = process.env.RECOVERY_COORDINATION_DIR || '/app/recovery-coordination';
  const file = path.join(directory, 'pending-restore.json');
  const raw = await fs.readFile(file);
  const journal = JSON.parse(raw.toString('utf8'));
  if (!isDeepStrictEqual(journal.protectedCatalogRestore, catalog)
    || journal.stagedDatabase !== staged || journal.safetyDatabase !== safety
    || journal.phase !== 'FILES_PROMOTED' || journal.operationId !== catalog.operationId
    || journal.checksum !== catalog.checkpointSha256) return fail('Native rollback journal mismatch.');
  const ack = path.join(directory, `native-rollback-${operation}-ready.json`);
  for (let attempt = 0; attempt < 120; attempt++) {
    const stat = await fs.lstat(ack).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!stat) { await new Promise(resolve => setTimeout(resolve, 250)); continue; }
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== 0 || (stat.mode & 0o777) !== 0o400
      || stat.size > 4096 || await fs.realpath(ack) !== ack) return fail('Invalid native rollback owner file.');
    const data = JSON.parse(await fs.readFile(ack, 'utf8'));
    if (!Number.isSafeInteger(data.holder) || data.holder <= 1 || typeof data.birth !== 'string'
      || !/^\d+\.\d{6}$/.test(data.birth) || data.operation !== operation
      || data.checksum !== catalog.checkpointSha256 || !isDeepStrictEqual(data.before, catalog.source.database)
      || !isDeepStrictEqual(data.after, catalog.database)
      || data.journalSha256 !== createHash('sha256').update(raw).digest('hex')
      || !(await fs.readFile(file)).equals(raw)) return fail('Native rollback owner binding changed.');
    return { pid: data.holder as number, birth: data.birth as string, operation };
  }
  return fail('Native rollback advisory owner did not acknowledge the exchange.');
}

/** Switch both database names and connection limits in one PostgreSQL transaction. */
export async function promoteProtectedDatabaseStage(databaseUrl: string, staged: string, safety: string,
  catalog?: ProtectedCatalogRestore) {
  const configured = new URL(databaseUrl);
  const current = decodeURIComponent(configured.pathname.slice(1));
  if (!/^sabalan_restore_[a-f0-9]{12}$/.test(staged) || !/^sabalan_safety_[a-f0-9]{12}$/.test(safety)
    || !current || current === 'postgres' || [staged, safety].includes(current)) {
    return fail('Protected database promotion requires the designated stage and safety databases.');
  }
  const direct = directMaintenance(process.env.DEPLOYMENT_TARGET_COMMIT);
  if (direct) await directDeploymentReceipt(catalog?.source);
  const advisory = (direct || catalog?.source.accountingRowsSha256) && !process.env.SYSTEM_RECOVERY_OPERATION_ID
    && process.env.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1'
    ? await nativeExchangeOwner(catalog!, staged, safety) : undefined;
  configured.pathname = '/postgres';
  await withTransaction(configured.toString(), 'READ WRITE', async client => {
    const { rows: [ownership] } = await client.query(`
      SELECT count(*) = 2 AS admitted FROM pg_database d JOIN pg_roles r ON d.datdba = r.oid
      WHERE r.rolname = session_user AND current_user = session_user AND r.rolsuper AND r.rolcanlogin
      AND (d.datname = $1 OR (d.datname = $2 AND d.datconnlimit = 0))
    `, [current, staged]);
    if (!ownership.admitted) fail('The protected owner or private staged database changed before promotion.');
    // A verified stage is an object identity, not just a reusable name.
    // Recheck both objects after ALTER, before committing either rename.
    const verifyPair = async (promoted: boolean) => {
      if (!catalog) return;
      const original = catalog.source.database, restored = catalog.database;
      if (original.name !== current || restored.name !== current || original.oid === restored.oid
        || original.systemIdentifier !== restored.systemIdentifier) {
        fail('The catalog rollback does not identify this source and stage.');
      }
      const { rows: [pair] } = await client.query(`
        SELECT (pg_control_system()).system_identifier::text = $1 AND NOT pg_is_in_recovery()
          AND EXISTS (SELECT FROM pg_database WHERE datname = $2 AND oid::text = $3
            AND datdba = (SELECT oid FROM pg_roles WHERE rolname = session_user)
            AND datconnlimit = $4 AND datallowconn AND NOT datistemplate)
          AND EXISTS (SELECT FROM pg_database WHERE datname = $5 AND oid::text = $6
            AND datdba = (SELECT oid FROM pg_roles WHERE rolname = session_user)
            AND datconnlimit = $7 AND datallowconn AND NOT datistemplate)
          AND NOT EXISTS (SELECT FROM pg_database WHERE datname = $8) AS valid
      `, [original.systemIdentifier, promoted ? safety : current, original.oid, promoted ? 0 : -1,
        promoted ? current : staged, restored.oid, promoted ? -1 : 0, promoted ? staged : safety]);
      if (pair?.valid !== true) fail('Protected catalog database identity changed during promotion.');
      if (advisory) {
        const { rows: [lock] } = await client.query(`
          SELECT EXISTS (SELECT FROM pg_stat_activity a JOIN pg_locks l USING (pid)
            WHERE a.pid=$1 AND extract(epoch FROM a.backend_start)=$2::numeric
              AND a.application_name=$3 AND a.datname='postgres' AND a.usename=current_user
              AND a.client_addr IS NULL AND l.database=a.datid AND l.locktype='advisory'
              AND l.granted AND l.mode='ExclusiveLock' AND l.classid=0
              AND l.objid=741936425 AND l.objsubid=1) AS held
        `, [advisory.pid, advisory.birth, 'sabalan-lock-' + advisory.operation]);
        if (lock?.held !== true) fail('Native rollback lost its original advisory holder.');
      }
    };
    await verifyPair(false);
    const liveName = quoteIdentifier(current);
    const stagedName = quoteIdentifier(staged);
    const safetyName = quoteIdentifier(safety);
    await client.query(`
      ALTER DATABASE ${liveName} RENAME TO ${safetyName};
      ALTER DATABASE ${safetyName} CONNECTION LIMIT 0;
      ALTER DATABASE ${stagedName} RENAME TO ${liveName};
      ALTER DATABASE ${liveName} CONNECTION LIMIT -1
    `);
    await verifyPair(true);
  });
}

export function configuredProtectedDatabaseRoleRecovery(env: NodeJS.ProcessEnv = process.env) {
  const runtime = env.DEPLOYMENT_CHECKPOINT_RUNTIME_USER;
  if (!runtime) return undefined;
  if (env.BACKEND_RUNTIME_ROLE !== 'control' || !env.DATABASE_URL) {
    return fail('A protected control-plane database session is required for role recovery.');
  }
  const control = nativePostgresCliConnection(env.DATABASE_URL);
  const parsed = new URL(control.url);
  const controlName = decodeURIComponent(parsed.username);
  if (runtime === controlName) {
    if (runtime === 'sabalan_application_runtime') return fail('The deployment credential is configured as the runtime identity.');
    return undefined;
  }
  if (runtime !== 'sabalan_application_runtime') return fail('Unsupported protected database runtime identity.');
  return { roles: { runtime, controller: 'sabalan_allocation_controller' }, source: decodeURIComponent(parsed.pathname.slice(1)) };
}

export type ProtectedDatabaseRoleRecovery = NonNullable<ReturnType<typeof configuredProtectedDatabaseRoleRecovery>>;

export async function assertProtectedRoleCheckpointBoundary(input: {
  prisma: PrismaClient;
  coordinationDir: string;
  id: string;
  phase: 'SERVICES_DRAINED' | 'ROLLBACK_STARTED' | 'MUTATION_STARTED';
  checksum?: string;
}) {
  const { id, phase, checksum } = input;
  const token = process.env.DEPLOYMENT_LEASE_TOKEN;
  const sessionPath = path.join(process.env.DEPLOYMENT_REPORT_DIR || '/app/deployment-reports', 'active-deployment-session.json');
  const session = JSON.parse(await fs.readFile(sessionPath, 'utf8'));
  const maintenance = await readDeploymentMaintenance(input.coordinationDir);
  if (!token || process.env.DEPLOYMENT_ID !== id || session.deploymentId !== id
    || session.leaseToken !== token || session.phase !== phase || maintenance?.deploymentId !== id
    || maintenance.releaseId !== session.releaseId
    || (phase !== 'SERVICES_DRAINED' && !/^[a-f0-9]{64}$/.test(checksum || ''))) {
    return fail('The protected role checkpoint requires the owned maintenance session and deployment lease.');
  }
  const active = await input.prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.deployment_operations
    WHERE "activeKey" = 'production' AND id = ${id} AND "releaseId" = ${session.releaseId}
      AND "leaseToken" = ${token} AND phase = ${phase} AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
      AND (${checksum ?? null}::text IS NULL OR (
        "checkpointJson"->>'checksum' = ${checksum ?? null}
        AND "checkpointJson"->>'localVerified' = 'true' AND "checkpointJson"->>'remoteVerified' = 'true'
      ))
  `;
  if (active.length !== 1) fail('The owned deployment lease or verified role checkpoint is no longer active.');
}
