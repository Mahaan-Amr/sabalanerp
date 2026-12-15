import { spawnSync } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { readSepidarOpeningEvidence } from './lib/sepidar-opening-controller.mjs';
import { sepidarOpeningTarget } from './sepidar-opening-release.mjs';

const role = 'sabalan_sepidar_opening_controller';
const scope = 'approved-57-customers';
const recordName = 'sepidar-opening-credential.json';
const format = 'sabalan-sepidar-opening-credential/v1';
const digest = /^[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9_-]{1,100}$/;
const databaseName = /^[A-Za-z0-9_]{1,63}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";

function requireProof(condition, gate = 'REJECTED') {
  if (!condition) throw new Error('SEPIDAR_OPENING_CREDENTIAL_' + gate);
}

function verifyHostLock(repository) {
  try {
    requireProof(process.platform === 'linux' && process.getuid() === 0
      && path.isAbsolute(repository) && realpathSync(repository) === repository);
    const directory = path.join(repository, '.deploy-state');
    const lock = path.join(directory, 'deployment.lock');
    const state = lstatSync(directory);
    const named = lstatSync(lock, { bigint: true });
    const held = fstatSync(9, { bigint: true });
    requireProof(state.isDirectory() && state.uid === 0 && !(state.mode & 0o022)
      && held.isFile() && held.uid === 0n && held.nlink === 1n && !(held.mode & 0o022n)
      && held.dev === named.dev && held.ino === named.ino);
    const locks = readFileSync('/proc/self/fdinfo/9', 'utf8')
      .matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm);
    requireProof([...locks].some(entry => entry[1] === String(held.ino)));
    return path.join(directory, 'sepidar-opening-owner');
  } catch {
    requireProof(false, 'HOST_LOCK_REQUIRED');
  }
}

function docker(args, input, timeout = 15_000) {
  const { DEPLOYMENT_LEASE_TOKEN: _lease, ...env } = process.env;
  const result = spawnSync('docker', args, { input, env, timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  requireProof(result.status === 0 && !result.error, 'TRANSPORT_UNVERIFIED');
  return result.stdout;
}

function postgresContainer(repository, target) {
  const containers = docker(['ps', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
    '--filter', 'label=com.docker.compose.service=postgres', '--format', '{{.ID}}']).trim().split('\n');
  requireProof(containers.length === 1 && digest.test(containers[0]), 'TARGET_UNVERIFIED');
  const [container] = JSON.parse(docker(['inspect', '--type', 'container', containers[0]]));
  const labels = container.Config.Labels;
  const networks = Object.entries(container.NetworkSettings.Networks);
  requireProof(container.Id === containers[0] && container.State.Running && !container.State.Restarting
    && labels['com.docker.compose.project'] === 'sabalanerp'
    && labels['com.docker.compose.project.working_dir'] === repository
    && labels['com.docker.compose.service'] === 'postgres' && labels['com.docker.compose.container-number'] === '1'
    && container.Config.Env.includes('POSTGRES_DB=' + target.database)
    && networks.length === 1 && networks[0][0] === target.network
    && networks[0][1].Aliases?.includes('postgres'), 'TARGET_UNVERIFIED');
  return container.Id;
}

const admin = (container, sql) => docker(['exec', '-i', container, 'sh', '-ec',
  'exec psql -XqAt -v ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"'], sql).trim();

const transaction = (checks, change = '', readback = '') => [
  'BEGIN;',
  "SET LOCAL search_path TO pg_catalog; SET LOCAL lock_timeout TO '2s'; SET LOCAL statement_timeout TO '5s';",
  'DO $boundary$ DECLARE principal pg_authid; expiry timestamptz; BEGIN',
  "IF NOT EXISTS (SELECT FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname = current_database() AND r.rolname = session_user AND r.rolsuper AND r.rolcanlogin AND session_user = current_user) THEN RAISE EXCEPTION 'database owner'; END IF;",
  'SELECT * INTO STRICT principal FROM pg_authid WHERE rolname = ' + literal(role) + ';',
  checks, change, 'END $boundary$;', readback, 'COMMIT;\n',
].join('\n');

const dormant = "NOT principal.rolcanlogin AND principal.rolpassword IS NULL AND principal.rolconnlimit = -1 AND (principal.rolvaliduntil IS NULL OR principal.rolvaliduntil = '-infinity'::timestamptz)";
const principalIdentity = "json_build_object('systemId', (SELECT system_identifier::text FROM pg_control_system()), 'roleOid', (SELECT oid::text FROM pg_authid WHERE rolname = " + literal(role) + '))';

function exactIdentity(record) {
  return 'IF principal.oid::text <> ' + literal(record.roleOid)
    + ' OR (SELECT system_identifier::text FROM pg_control_system()) <> ' + literal(record.systemId)
    + " THEN RAISE EXCEPTION 'database identity'; END IF;";
}

function leaseChecks({ deploymentId, releaseId, leaseToken, buildCommit }) {
  return [
    'IF NOT (' + dormant + ") OR EXISTS (SELECT FROM pg_stat_activity WHERE usesysid = principal.oid) THEN RAISE EXCEPTION 'credential preimage'; END IF;",
    'IF principal.rolsuper OR principal.rolcreatedb OR principal.rolcreaterole OR principal.rolinherit OR principal.rolreplication OR principal.rolbypassrls',
    'OR EXISTS (SELECT FROM pg_auth_members WHERE member = principal.oid OR roleid = principal.oid)',
    'OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = principal.oid)',
    "OR EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = principal.oid AND deptype = 'o')",
    "OR NOT has_database_privilege(principal.oid, current_database(), 'CONNECT') OR has_database_privilege(principal.oid, current_database(), 'CREATE')",
    "OR NOT has_schema_privilege(principal.oid, 'public', 'USAGE') OR EXISTS (SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_schema_privilege(principal.oid, n.oid, 'CREATE'))",
    "OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND (has_table_privilege(principal.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_any_column_privilege(principal.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))",
    "OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname !~ '^pg_' AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(principal.oid, c.oid, 'USAGE, SELECT, UPDATE') ELSE false END)",
    "OR EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname !~ '^pg_' AND p.prosecdef AND has_function_privilege(principal.oid, p.oid, 'EXECUTE') AND p.oid <> ALL (array_remove(ARRAY[to_regprocedure('public.sepidar_customer_opening_lock(text,text,text)'), to_regprocedure('public.sepidar_customer_opening_register_manifest(text,text,text,text,text)'), to_regprocedure('public.sepidar_cheque_batch_register(text,text,text,text,text)')], NULL)))",
    "OR NOT has_function_privilege(principal.oid, 'public.sepidar_customer_opening_lock(text,text,text)', 'EXECUTE')",
    "OR NOT has_function_privilege(principal.oid, 'public.sepidar_customer_opening_register_manifest(text,text,text,text,text)', 'EXECUTE') THEN RAISE EXCEPTION 'controller grants'; END IF;",
    "IF NOT EXISTS (SELECT FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock' AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1 AND a.datname = 'postgres' AND a.usename = session_user AND a.application_name = " + literal('sabalan-lock-' + deploymentId) + ") THEN RAISE EXCEPTION 'advisory fence'; END IF;",
    'SELECT least(o."leaseExpiresAt" AT TIME ZONE \'UTC\', clock_timestamp() + interval \'80 seconds\') INTO STRICT expiry FROM public.deployment_operations o',
    'WHERE o.id = ' + literal(deploymentId) + ' AND o."releaseId" = ' + literal(releaseId) + ' AND o."targetCommit" = ' + literal(buildCommit),
    'AND encode(sha256(convert_to(o."leaseToken", \'UTF8\')), \'hex\') = ' + literal(sha256(leaseToken)),
    "AND o.phase = 'MIGRATIONS_APPLIED' AND o.\"activeKey\" = 'production' AND o.\"leaseExpiresAt\" AT TIME ZONE 'UTC' > clock_timestamp() + interval '30 seconds'",
    "AND o.\"checkpointJson\" ->> 'deploymentId' = o.id AND o.\"checkpointJson\" ->> 'releaseId' = o.\"releaseId\"",
    "AND o.\"checkpointJson\" -> 'localVerified' = 'true'::jsonb AND o.\"checkpointJson\" -> 'remoteVerified' = 'true'::jsonb",
    "AND o.\"checkpointJson\" -> 'restoreVerified' = 'true'::jsonb AND o.\"checkpointJson\" -> 'manifestReadable' = 'true'::jsonb",
    "AND o.\"checkpointJson\" ->> 'checksum' ~ '^[a-f0-9]{64}$' FOR SHARE;",
  ].join('\n');
}

function credentialVerifier(password) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const client = createHmac('sha256', salted).update('Client Key').digest();
  const server = createHmac('sha256', salted).update('Server Key').digest();
  try {
    return 'SCRAM-SHA-256$4096:' + salt.toString('base64') + '$'
      + createHash('sha256').update(client).digest('base64') + ':' + server.toString('base64');
  } finally {
    salted.fill(0);
    client.fill(0);
    server.fill(0);
  }
}

function syncDirectory(directory) {
  const fd = openSync(directory, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function readRecord(directory) {
  try { lstatSync(directory); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const read = privateDirectoryReader(directory);
  const file = path.join(directory, recordName);
  try { lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const record = JSON.parse(read(recordName, 1024));
  requireProof(record.format === format && id.test(record.deploymentId ?? '') && id.test(record.network ?? '')
    && id.test(record.releaseId ?? '') && /^[a-f0-9]{40}$/.test(record.buildCommit ?? '') && digest.test(record.leaseTokenSha256 ?? '')
    && databaseName.test(record.database ?? '') && /^[0-9]{1,20}$/.test(record.systemId ?? '')
    && /^[0-9]{1,10}$/.test(record.roleOid ?? '') && digest.test(record.verifierSha256 ?? ''), 'RECOVERY_UNVERIFIED');
  return record;
}

function publishRecord(directory, record) {
  // Publish only a complete durable intent. A crash before publication cannot have enabled login.
  try {
    mkdirSync(directory, { mode: 0o700 });
    syncDirectory(path.dirname(directory));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  privateDirectoryReader(directory);
  const staged = path.join(directory, recordName + '.' + randomBytes(12).toString('hex'));
  const fd = openSync(staged, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(record) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(staged, path.join(directory, recordName));
  syncDirectory(directory);
}

function retire(repository, directory) {
  const record = readRecord(directory);
  if (!record) return;
  const target = postgresContainer(repository, record);
  const exact = exactIdentity(record);
  const ownership = [
    'IF NOT EXISTS (SELECT FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype = \'advisory\' AND l.granted AND l.mode = \'ExclusiveLock\' AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1 AND a.datname = \'postgres\' AND a.usename = session_user AND a.application_name = ' + literal('sabalan-lock-' + record.deploymentId) + ") THEN RAISE EXCEPTION 'advisory fence'; END IF;",
    'PERFORM 1 FROM public.deployment_operations o WHERE o.id = ' + literal(record.deploymentId)
      + ' AND o."releaseId" = ' + literal(record.releaseId) + ' AND o."targetCommit" = ' + literal(record.buildCommit)
      + " AND o.\"activeKey\" = 'production' AND encode(sha256(convert_to(o.\"leaseToken\", 'UTF8')), 'hex') = " + literal(record.leaseTokenSha256)
      + "; IF NOT FOUND THEN RAISE EXCEPTION 'credential release owner'; END IF;",
  ].join('\n');
  const owns = 'principal.rolcanlogin AND principal.rolconnlimit = 1 AND principal.rolvaliduntil IS NOT NULL AND '
    + "encode(sha256(convert_to(principal.rolpassword, 'UTF8')), 'hex') = " + literal(record.verifierSha256);
  const reset = 'IF NOT (' + dormant + ') THEN ' + ownership + ' IF (' + owns + ') IS DISTINCT FROM true THEN '
    + "RAISE EXCEPTION 'credential ownership'; END IF; "
    + 'ALTER ROLE ' + role + " NOLOGIN PASSWORD NULL CONNECTION LIMIT -1 VALID UNTIL '-infinity'; END IF;";
  admin(target, transaction(exact, reset));
  // NOLOGIN is committed before terminating existing connections, so no replacements can enter.
  const connected = 'EXISTS (SELECT FROM pg_stat_activity WHERE usesysid = principal.oid)';
  const disconnect = 'IF NOT (' + dormant + ") THEN RAISE EXCEPTION 'credential still active'; END IF; IF " + connected + ' THEN '
    + ownership + ' PERFORM pg_terminate_backend(pid, 3000) FROM pg_stat_activity WHERE usesysid = principal.oid; END IF;'
    + ' PERFORM pg_stat_clear_snapshot();'
    + ' IF ' + connected + " THEN RAISE EXCEPTION 'credential still in use'; END IF;";
  admin(target, transaction(exact, disconnect));
  unlinkSync(path.join(directory, recordName));
  syncDirectory(directory);
}

function enroll(repository, directory, args) {
  const [evidenceDirectory, candidateImage, retainedImage, qualificationSha256] = args;
  requireProof(!readRecord(directory), 'RECOVERY_REQUIRED');
  requireProof(!/[,\r\n]/.test(evidenceDirectory) && imageId.test(candidateImage) && imageId.test(retainedImage)
    && digest.test(qualificationSha256));
  const rendered = JSON.parse(readFileSync(0, 'utf8'));
  const target = sepidarOpeningTarget(rendered);
  const options = { accounting57: true, approvalKeySha256: 'none', qualificationSha256 };
  const { qualification } = readSepidarOpeningEvidence(privateDirectoryReader(evidenceDirectory), options);
  requireProof(qualification.candidateImage === candidateImage && qualification.retainedImage === retainedImage
    && /^[a-f0-9]{40}$/.test(qualification.buildCommit));
  const { DEPLOYMENT_ID: deploymentId, DEPLOYMENT_RELEASE_ID: releaseId, DEPLOYMENT_LEASE_TOKEN: leaseToken } = process.env;
  requireProof(id.test(deploymentId ?? '') && id.test(releaseId ?? '') && digest.test(leaseToken ?? ''));
  const container = postgresContainer(repository, target);
  const checks = leaseChecks({ deploymentId, releaseId, leaseToken, buildCommit: qualification.buildCommit });
  const identity = JSON.parse(admin(container, transaction(checks, '', 'SELECT ' + principalIdentity + ';')));
  const password = Buffer.from(randomBytes(32).toString('base64url'), 'ascii');
  const verifier = credentialVerifier(password);
  const record = { format, deploymentId, releaseId, buildCommit: qualification.buildCommit,
    leaseTokenSha256: sha256(leaseToken), ...target, ...identity, verifierSha256: sha256(verifier) };
  try {
    publishRecord(directory, record);
    const change = "EXECUTE format('ALTER ROLE " + role + " LOGIN CONNECTION LIMIT 1 PASSWORD %L VALID UNTIL %L', "
      + literal(verifier) + ', expiry);';
    admin(container, transaction(exactIdentity(record) + checks, change));
    const managedControllerUrl = 'postgresql://' + role + ':' + password.toString('ascii') + '@postgres:5432/' + target.database;
    const input = JSON.stringify({ deploymentId, releaseId, leaseToken, approvalKeySha256: 'none',
      qualificationSha256, candidateImage, retainedImage, database: target.database, scope, managedControllerUrl });
    const output = docker(['run', '--rm', '-i', '--pull', 'never', '--network', target.network,
      '--user', '0:0', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--label', 'io.sabalan.deployment.id=' + deploymentId,
      '--mount', 'type=bind,src=' + evidenceDirectory + ',dst=/sepidar-opening-evidence,readonly',
      candidateImage, 'node', '/app/operations/deploy/scripts/sepidar-opening-release.mjs', 'activate'], input, 45_000);
    const admission = JSON.parse(output);
    requireProof(typeof admission.manifestText === 'string' && sha256(admission.manifestText) === admission.manifestSha256);
    return output;
  } finally {
    password.fill(0);
    retire(repository, directory);
  }
}

try {
  const [command, repository, ...args] = process.argv.slice(2);
  requireProof((command === 'enroll' && args.length === 4) || (['identify', 'retire'].includes(command) && args.length === 0));
  const directory = verifyHostLock(repository);
  if (command === 'identify') process.stdout.write(readRecord(directory)?.deploymentId ?? '');
  else if (command === 'retire') retire(repository, directory);
  else process.stdout.write(enroll(repository, directory, args));
} catch (error) {
  const message = /^SEPIDAR_OPENING_CREDENTIAL_[A-Z_]+$/.test(error.message) ? error.message : 'SEPIDAR_OPENING_CREDENTIAL_REJECTED';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}
