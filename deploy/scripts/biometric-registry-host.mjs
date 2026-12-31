import { legacyHistory, legacyJournalPrefix } from './biometric-legacy-journal.mjs';
import { priorWorkerTuples } from './erp-worker-bind-identity.mjs';
import {nativeApiSlotBind,closedPredecessor,blockedApiHealth,recoveredApiClosure,configuredRetainedWorker} from './erp-api-carrier.mjs';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { configurationImports, readPinnedContent } from './prebuilt-release-plan.mjs';
import { readMaintenanceRecord, validateMaintenanceResume } from '../../backend/scripts/maintenance-image-binding.mjs';
import { assertProtectedErpRemoteMount, verifyProtectedErpTarget } from './protected-erp-target.mjs';
import { configurationState, digest, privateDocument, required } from './biometric-registry-state.mjs';
import { admissionHistoryVerifier, admissionTrust, drainHistory, independentRegistryReview, installationHistory, installationStartHistory,
  interruptedDrainObservation, pointerEvidence } from './biometric-registry-review.mjs';
import { registrySource, registryTarget, verifyBiometricFleet, withStagedReaderViews } from './biometric-registry-binding.mjs';
import { readBack, snapshot } from './biometric-registry-checkpoint.mjs';
import { runProtectedBiometricOperation } from './biometric-registry-operations.mjs';

import { verifyCreatedRestoredWorker } from './erp-worker-created.mjs';
import {apiRenderPin, captureRetainedApis, withRecoveredApis} from './erp-retained-api-recovery.mjs';
import {generationOneBoundary, completedEnrollmentCheckpoint} from './erp-generation-one-boundary.mjs';
import {verifyEnrollmentFleet} from './erp-enrollment-fleet.mjs';
import { enrolledCut, enrollmentWorker } from './erp-enrolled-cut.mjs';
import { verifyRetainedApiCreated } from './erp-retained-api-created.mjs';

const liveOwners = new WeakSet();
export const isLiveDeploymentOwner = owner => liveOwners.has(owner);
const repository = '/opt/sabalanerp';
const envFile = repository + '/deploy/.env.prod';
const sha = input => createHash('sha256').update(input).digest('hex');
const env = {PATH: '/usr/bin:/bin', LC_ALL: 'C'};
const load = createRequire(import.meta.url);
const bundle = name => {
  const file = fileURLToPath(new URL('../../backend/dist/services/' + name + '.js', import.meta.url));
  readPinnedContent(file, undefined, {maximum: 2 ** 20});
  return load(file);
};

function execute(program, args, input, environment = env, maxBuffer = 16 * 1024 ** 2) {
  return execFileSync(program, args, {cwd: repository, encoding: 'utf8', env: environment, input,
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], timeout: 12000, maxBuffer}).trim();
}

function databaseIdentity() {
  const script = fileURLToPath(new URL('./native_postgres.py', import.meta.url));
  const pin = JSON.parse(execute('/usr/bin/python3', ['-IB', script, 'verify']));
  required(pin.database === 'sabalanerp' && pin.auth === 'scram' && pin.operator === pin.peerRole &&
    pin.socketDirectory === '/run/sabalan-postgres' && pin.psqlPath === '/usr/lib/postgresql/16/bin/psql');
  return pin;
}

// Host-only, read-only snapshot following erp_native_checkpoint.py. No new Prisma
// pool or application database credentials. Never return the database token over stdout.
function activeStore(pin, session, registering = false, measuring = false) {
  let holder;
  const query = `SELECT json_build_object(${measuring ? "'checkpoint',d.\"checkpointJson\"," : ''}'deploymentId',d.id,'releaseId',d."releaseId",
    'targetCommit',d."targetCommit",'owner',d.owner,'phase',d.phase,
    'expires',floor(extract(epoch from d."leaseExpiresAt")*1000)::bigint,
    'tokenHash',encode(sha256(convert_to(d."leaseToken",'UTF8')),'hex'),
    'operator',current_user,'databaseOid',db.oid::text,
    'systemIdentifier',(pg_control_system()).system_identifier::text,
    'holder',json_build_array(a.pid,extract(epoch from a.backend_start)::text))
    FROM public.deployment_operations d CROSS JOIN pg_database db
    CROSS JOIN pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid
    WHERE d."activeKey"='production' AND d."completedAt" IS NULL
      AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
      AND db.datname=current_database() AND db.datname='sabalanerp'
      AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()
      AND inet_server_addr() IS NULL AND current_setting('listen_addresses')=''
      AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
      AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1 AND l.database=a.datid
      AND a.datname='postgres' AND a.application_name='sabalan-lock-'||d.id AND a.usename=current_user`;
  return {async findActive(retiredNamespace, rebindNamespace) {
    // Same read-only statement as the live lease and advisory holder. The
    // old tag is a cluster-wide exclusion, never proof of a new pool's owner.
    let quiet = '';
    if (retiredNamespace !== undefined) {
      required(typeof retiredNamespace === 'string' && /^sabalan-rt-[a-f0-9]{48}$/.test(retiredNamespace));
      quiet = `
      AND current_setting('track_activities')='on'
      AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user
        AND (rolsuper OR pg_has_role(current_user,'pg_read_all_stats','USAGE')))
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE application_name='${retiredNamespace}')
      AND NOT EXISTS (SELECT FROM pg_prepared_xacts)`;
    }
    // Mirror verify_erp_api_worker only at the API grant boundary. A tagged
    // session is a readiness condition, not the identity of the Worker.
    if (rebindNamespace !== undefined) {
      required(retiredNamespace !== undefined && rebindNamespace !== retiredNamespace &&
        typeof rebindNamespace === 'string' && /^sabalan-rt-[a-f0-9]{48}$/.test(rebindNamespace));
      quiet += `
      AND EXISTS (SELECT FROM pg_stat_activity s WHERE s.datid=db.oid
        AND s.backend_type='client backend' AND s.application_name='${rebindNamespace}')`;
    }
    const row = JSON.parse(execute(pin.psqlPath, ['-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pin.socketDirectory,
      '-p', '5432', '-U', pin.operator, '-d', 'dbname=sabalanerp require_auth=scram-sha-256 passfile=/etc/sabalan-postgres/pgpass'],
    (rebindNamespace === undefined ? query : query.replace("SELECT json_build_object(",
      "SELECT json_build_object('tracking',current_setting('track_activities'),"+
      "'superuser',(SELECT rolsuper FROM pg_roles WHERE rolname=current_user),"+
      "'stats',pg_has_role(current_user,'pg_read_all_stats','USAGE'),")) + quiet + (registering ? ` AND EXISTS (
      SELECT FROM public.deployment_operations original
      WHERE original.id='deploy-'||d."releaseId" AND original."releaseId"=d."releaseId"
        AND original."targetCommit"=d."targetCommit" AND original.phase='COMPLETED'
        AND original."activeKey" IS NULL AND original."completedAt"<d."startedAt"
        AND NOT EXISTS (SELECT FROM public.deployment_operations other
          WHERE other.id<>d.id AND other.id<>original.id AND other."startedAt">=original."completedAt")
    )` : '') + ';', {...env, PGCONNECT_TIMEOUT: '4', PGCLIENTENCODING: 'UTF8',
      PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=5000 -c search_path=pg_catalog'},measuring ? 65 * 1024 ** 2 : undefined));
    required(['operator','databaseOid','systemIdentifier'].every(k => row[k] === pin[k]) &&
      ['deploymentId','releaseId','targetCommit','owner','phase'].every(k => row[k] === session[k]) &&
      row.tokenHash === sha(session.leaseToken) && row.expires > Date.now() + 30000);
    holder ??= row.holder;
    required(isDeepStrictEqual(holder, row.holder));
    return {...row, leaseExpiresAt: new Date(row.expires), leaseToken: session.leaseToken};
  }};
}

// The administrative observer sees the lease identity, never the token.
export async function observeBiometricLease(session, retiredNamespace) {
  const pin = databaseIdentity();
  const {databaseOid,systemIdentifier,holder,expires} = await activeStore(pin,session,session.purpose === 'biometric-pc03').findActive(retiredNamespace);
  return {databaseOid,systemIdentifier,holder,expires};
}

export async function observeRebindLease(session, retiredNamespace, activeNamespace) {
  required(session.phase === 'TRAFFIC_BLOCKED' && retiredNamespace && activeNamespace);
  const {databaseOid,systemIdentifier,holder,expires,tracking,superuser,stats} =
    await activeStore(databaseIdentity(),session).findActive(retiredNamespace,activeNamespace);
  required(tracking === 'on' && typeof superuser === 'boolean' && typeof stats === 'boolean' && (superuser || stats));
  return {lease:{databaseOid,systemIdentifier,holder,expires},track_activities:tracking,
    rolsuper:superuser,pgReadAllStatsUsage:stats,
    workerSession:{datid:databaseOid,backend_type:'client backend',application_name:activeNamespace}};
}

// Only the two public digests can leave the authenticated primary.
export async function observeBiometricCheckpoint(session,expected) {
  required(session.phase === 'REMOTE_CHECKPOINT_VERIFIED');
  const pin = databaseIdentity();
  const {checkpoint,databaseOid,systemIdentifier,holder,expires} =
    await activeStore(pin,session,false,true).findActive();
  const lease = {databaseOid,systemIdentifier,holder,expires};
  required(isDeepStrictEqual(lease,expected));
  const {observeNativeCheckpoint} = await import('./biometric-native-checkpoint.mjs');
  const {checkpointSha256,canonicalMetadataSha256} = observeNativeCheckpoint({session,lease,checkpoint});
  required(digest(checkpointSha256) && digest(canonicalMetadataSha256) &&
    isDeepStrictEqual(await observeBiometricLease(session),lease));
  return {checkpointSha256,canonicalMetadataSha256};
}

// The administrator independently reconstructs the live definition. Only
// the two pre-stop reviews need the existing open lock description.
function shareReviewLock(socket) {
  // Passing a Socket as child stdio stops the parent's reads. Keep the
  // review reply on the original stream and inherit only its descriptor.
  const fd = socket._handle?.fd;
  required(Number.isSafeInteger(fd) && fd > 2 && fd !== 9 &&
    !socket.destroyed && socket.readable && socket.writable && fs.fstatSync(fd).isSocket());
  const script = [
    'import array,os,socket,struct',
    's=socket.socket(fileno=3)',
    'pid,uid,gid=struct.unpack("3i",s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))',
    'assert pid>1 and uid==gid==0',
    'assert os.path.samestat(os.fstat(9), os.lstat("/opt/sabalanerp/.deploy-state/deployment.lock"))',
    'assert s.sendmsg([b"F"],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array("i",[9]))])==1',
  ].join('\n');
  const child = spawn('/usr/bin/python3',['-IB','-c',script],{
    stdio:['ignore','ignore','ignore',fd,'ignore','ignore','ignore','ignore','ignore',9],
    timeout:2000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  return new Promise((resolve,reject) => {
    child.once('error',reject);
    child.once('close',(code,signal)=>code === 0 && !signal ? resolve() :
      reject(new Error('BIOMETRIC_REVIEW_LOCK_UNPROVEN')));
  });
}

export async function observeArchivedReaderRecovery(template) {
  const {archivedReaderRecovery} = await import('./biometric-reader-recovery-pin.mjs');
  const settings = deploymentSettings();
  const {remote,backupHost} = settings;
  settings.check();
  await assertProtectedErpRemoteMount(remote,backupHost,false);
  const mount = fs.statSync(remote);
  const result = archivedReaderRecovery(template,fs.readdirSync(remote),
    installationHistoryReader(remote,mount),admissionHistoryVerifier());
  await assertProtectedErpRemoteMount(remote,backupHost,false);
  required(fs.statSync(remote).dev === mount.dev);
  settings.check();
  return result;
}

export async function previewAdministrativeWorker(session, inventory, rows, preview, guard) {
  required(typeof preview === 'function' && session.phase === 'TRAFFIC_BLOCKED' &&
    rows.at(-1)?.event === 'lease-heartbeat' && await guard() === true);
  const settings = deploymentSettings();
  const pin = databaseIdentity();
  settings.check();
  settings.assertRegistryDisabled();
  const result = await preview({session,inventory,rows,pin,guard,reports:settings.reports,
    settings:Object.freeze({composeBase:settings.composeBase,reports:settings.reports,
      check:settings.check,assertRegistryDisabled:settings.assertRegistryDisabled})});
  settings.check();
  required(await guard() === true && isDeepStrictEqual(databaseIdentity(),pin) &&
    digest(result?.workerDefinitionSha256));
  return result.workerDefinitionSha256;
}

async function requestRecoveryObservation({remote, trust, guard, challenge, step = false}) {
  required(challenge.command === 'installation-drain-recover' && challenge.phase === 'TRAFFIC_BLOCKED');
  const kind = step ? 'reader-recovery-step' : 'installation-gate';
  const {FilesystemRemoteCheckpointStore} = bundle('deploymentCheckpointStorage');
  const review = independentRegistryReview({trust, guard, local: '/run/sabalan-biometric-recovery', remote, challenge,
    store: new FilesystemRemoteCheckpointStore(remote, {maxTransientUploadRetries: 0})});
  await review.request(kind, {});
  await guard();
  await requestIndependentReview(review, challenge.command, kind);
  await guard();
  const observed = interruptedDrainObservation({remote, trust, guard, challenge, step});
  return Object.freeze({async read(selector) {
    required(selector === kind);
    const proof = await observed.read(selector);
    required(proof.operationId === review.operationId);
    return proof;
  }});
}

async function requestIndependentReview(review, command, kind) {
  const {createConnection} = await import('node:net');
  required(digest(review.operationId) && (
    ['carrier','deployment'].includes(kind) ? command === 'verify-enrollment' :
    ['registration','registration-prepared'].includes(kind) ? command === 'register-pc03' :
    kind === 'early-return' ? command === 'early-rollback-carriers' :
    kind === 'enrolled-return' ? command === 'enrolled-rollback-carriers' :
    kind === 'installation-gate' ? /^installation-[a-z-]+$/.test(command) :
    kind === 'reader-recovery-step' ? command === 'installation-drain-recover' :
    kind === 'installation-staged' ? command === 'installation-stage' :
    command === 'installation-initialize' && ['installation','initial','installation-completion'].includes(kind)));
  const endpoint = '/var/lib/sabalan-blue-green/sms-review.sock';
  const info = fs.lstatSync(endpoint);
  required(info.isSocket() && info.uid === 0 && (info.mode & 0o7777) === 0o600 &&
    fs.realpathSync(endpoint) === endpoint);
  const socket = createConnection(endpoint);
  let shared;
  try {
    await new Promise((resolve,reject) => {
      const expected = Buffer.from('REVIEWED\n');
      let received = Buffer.alloc(0);
      const fail = () => reject(new Error('BIOMETRIC_REVIEW_RELAY_UNAVAILABLE'));
      const preview = kind === 'installation-gate' && ['installation-drain-check','installation-drain'].includes(command);
      const archive = ['installation-drain-recover','installation-drained','installation-prepare','installation-stage','installation-initialize',
        'early-rollback-carriers','enrolled-rollback-carriers'].includes(command);
      const timeout = command === 'installation-prepare' ? 268000 :
        command === 'register-pc03' ? 32000 :
        archive || preview || command === 'verify-enrollment' ? 148000 : 28000;
      socket.setTimeout(timeout, fail);
      socket.once('error', fail);
      socket.once('connect',() => socket.write([review.operationId, command, kind].join(' ')+'\n',error => {
        if (error) return fail();
        if (preview) {
          try {
            const current = fs.lstatSync(endpoint);
            required(info.dev === current.dev && info.ino === current.ino);
            shared = shareReviewLock(socket);
            shared.catch(fail);
          } catch { fail(); }
        }
      }));
      socket.on('data', chunk => {
        received = Buffer.concat([received,chunk]);
        if (!expected.subarray(0,received.length).equals(received)) fail();
      });
      socket.once('end',() => received.equals(expected) ? resolve() : fail());
      socket.once('close', fail);
    });
    await shared;
  } finally { socket.destroy(); }
}

function readerCensus() {
  const docker = args => execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args]);
  const ids = docker(['ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
    '--filter', 'label=com.docker.compose.oneoff=False']).split(/\s+/);
  required(ids.length && ids.every(digest));
  const rows = JSON.parse(docker(['inspect', '--type=container', ...ids])).filter(row => {
    const name = row.Config.Labels['com.docker.compose.service'];
    return name === 'backend' || name.startsWith('backend-api-') ||
      row.Config.Env.some(line => line.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=') || line === 'BACKEND_RUNTIME_ROLE=erp-api');
  }).sort((a,b) => a.Id.localeCompare(b.Id));
  return rows;
}

function readerRows() {
  const rows = readerCensus();
  required(rows.filter(row => row.Config.Labels['com.docker.compose.service'] === 'backend').length === 1);
  return rows;
}

function requireNeverStartedReader(row) {
  const {State: s, HostConfig: host} = row;
  required(s.Status === 'created' && s.Pid === 0 && s.Running === false && s.Paused === false &&
    s.Restarting === false && s.Dead === false && s.OOMKilled === false && s.ExitCode === 0 &&
    s.Error === '' && s.StartedAt === '0001-01-01T00:00:00Z' && s.FinishedAt === s.StartedAt &&
    row.RestartCount === 0 && host.RestartPolicy.Name === 'no' && host.RestartPolicy.MaximumRetryCount === 0 &&
    host.AutoRemove === false && host.PublishAllPorts === false &&
    ['none','sabalanerp_app_network'].includes(host.NetworkMode) &&
    [host.PortBindings, row.NetworkSettings.Ports].every(ports => ports === null || isDeepStrictEqual(ports, {})));
}

function checkCreatedIdentity(readers, stagedFleetSha256) {
  const services = new Set(), ids = new Set();
  const identities = readers.map(row => {
    requireNeverStartedReader(row);
    const labels = row.Config.Labels;
    const service = labels['com.docker.compose.service'];
    required(digest(row.Id) && !ids.has(row.Id) && !services.has(service) &&
      labels['com.docker.compose.project'] === 'sabalanerp' &&
      labels['com.docker.compose.oneoff'] === 'False' && /^sha256:[a-f0-9]{64}$/.test(row.Image));
    ids.add(row.Id);
    services.add(service);
    if (service === 'backend') return [row.Id, service, row.Image, null];
    const buildId = labels['io.sabalan.browser.build-id'];
    required(typeof buildId === 'string' && buildId.length > 0 &&
      service === 'backend-api-' + sha(buildId).slice(0, 48) &&
      isDeepStrictEqual(row.Config.Env.filter(line => line.startsWith('ERP_API_BUILD_ID=')),
        ['ERP_API_BUILD_ID=' + buildId]));
    return [row.Id, service, row.Image, buildId];
  });
  required(services.has('backend') &&
    sha(JSON.stringify(identities.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))) === stagedFleetSha256);
}

function installationHistoryReader(remote, mount) {
  return name => {
    const file = path.join(remote, name);
    const st = fs.lstatSync(file, {bigint:true});
    required(st.isFile() && st.dev === BigInt(mount.dev) && st.uid === BigInt(mount.uid) &&
      st.nlink === 1n && (st.mode & 0o7777n) === 0o600n && st.size > 0n && st.size <= 65536n &&
      fs.realpathSync(file) === file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const buf = Buffer.alloc(65537);
      const n = fs.readSync(fd, buf);
      const stable = now => ['dev','ino','size','ctimeNs','mtimeNs'].every(k => now[k] === st[k]);
      required(BigInt(n) === st.size && stable(fs.fstatSync(fd,{bigint:true})) &&
        stable(fs.lstatSync(file,{bigint:true})));
      return buf.subarray(0,n);
    } finally { fs.closeSync(fd); }
  };
}

// Archived identities never stand in for live Docker observations.
function signedStageHistory({mode, session, sessionPath, rows, pin, remote, mount, trust}, checkLive) {
  required(mode === inspectEarly || mode === inspectInstall);
  const recorded = rows.some(row => row.event === 'biometric-installation-completed');
  required(recorded || checkLive);
  required(session.phase === 'MUTATION_STARTED' && registryPresent() &&
    !rows.some(row => ['TRAFFIC_OPENED','ROLLBACK_STARTED','RELEASE_STARTED'].includes(row.phase) ||
      row.event === 'protected-configuration-verified'));
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  required(cuts.length === 1 && cuts[0].phase === 'REMOTE_CHECKPOINT_VERIFIED');
  const cut = cuts[0];
  const {deploymentId, releaseId, targetCommit, phase} = session;
  const maintenanceSha256 = session.maintenanceImages.planSha256;
  const rollbackReleaseSetSha256 = installationRollbackPin({targetCommit, maintenanceSha256}, session, rows[0].details);
  const expected = {deploymentId, releaseId, targetCommit, phase, maintenanceSha256, rollbackReleaseSetSha256,
    installation: cut.hash, closureSha256: readerClosure(rows, session), command: 'installation-stage',
    databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier};
  const verifier = admissionHistoryVerifier();
  const read = installationHistoryReader(remote, mount);
  const history = () => {
    trust.current();
    const matches = [];
    for (const name of fs.readdirSync(remote)) {
      if (!/^[a-f0-9]{64}-installation-staged[.]json$/.test(name)) continue;
      const raw = read(name);
      const {format, kind, operationId, stagedFleetSha256, ...binding} = JSON.parse(raw);
      if (binding.deploymentId !== deploymentId) continue;
      required(format === 'sabalan-biometric-review/v1' && kind === 'installation-staged' &&
        operationId === name.slice(0,64) && digest(stagedFleetSha256) && digest(binding.approvalSha256) &&
        Object.keys(expected).every(k => binding[k] === expected[k]));
      const input = {repository, sessionPath, phase, command: expected.command, approvalSha256: binding.approvalSha256,
        maintenanceSha256, deploymentId, releaseId, targetCommit, heartbeat: binding.heartbeat, installation: cut.hash};
      required(digest(binding.workerReference) && binding.installationRequestSha256 ===
        sha(JSON.stringify(Object.keys(input).sort().map(key => [key, input[key]]))));
      const i = rows.findIndex(row => row.hash === binding.heartbeat);
      // A completed installation has one extra journal entry. Its signed
      // receipt and both recovery references are checked by inspectInterruption.
      const completed = rows.filter(row => row.event === 'biometric-installation-completed');
      required(completed.length <= Number(mode === inspectInstall) &&
        (!completed.length || (completed[0].details.installation === cut.hash && completed[0].sequence > i + 1)) &&
        i > rows.indexOf(cut) && i < rows.length - 1 && rows.slice(i).every(row =>
        row.phase === phase && (row.event === 'lease-heartbeat' || row === completed[0])) &&
        Date.parse(rows[i].details.leaseExpiresAt) === binding.reviewExpiresAt);
      const signed = read(operationId + '-installation-staged.signed');
      const decision = verifier.verify(JSON.parse(signed));
      const p = decision.proof;
      required(decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind &&
        decision.approved === true && decision.requestSha256 === sha(raw) &&
        p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
        p.operationId === operationId && isDeepStrictEqual(p.binding, binding) &&
        p.stagedFleetSha256 === stagedFleetSha256 && p.independentAdmission === binding.approvalSha256 &&
        p.closureSha256 === expected.closureSha256 && p.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
        ['legacyCheckpoint','rollbackInventory','independentReadback'].every(k => p[k] === cut.details[k]) &&
        [p.validFrom,p.expiresAt].every(Number.isSafeInteger) && p.validFrom <= Date.now() &&
        p.validFrom < p.expiresAt && p.expiresAt <= binding.reviewExpiresAt);
      if (recorded) {
        const original = recordedReaders(rows, input, session, p);
        const worker = enrollmentWorker(original, p.validFrom);
        required(digest(p.recoveryReadySha256) && digest(p.recoveryHandoff));
        if (checkLive) checkLive(original, worker);
      }
      matches.push({operationId, stagedFleetSha256, decision:sha(signed),
        recoveryReadySha256:p.recoveryReadySha256, recoveryHandoff:p.recoveryHandoff});
    }
    trust.current();
    required(matches.length === 1);
    return matches[0];
  };
  return history;
}

function registryPresent() {
    const st = fs.lstatSync(registrySource);
    return st.isDirectory() && st.uid === 0 && (st.mode & 0o7777) === 0o700 &&
      fs.realpathSync(registrySource) === registrySource;
}

function inspectionInventory(options) {
  const {mode, rows} = options;
  required(mode === inspectEarly || mode === inspectInstall);
  const first = readerRows();
  // A recorded installation in MUTATION_STARTED still owns the never-started
  // fleet. Do not lose the signed stage binding through the ordinary census.
  const recorded = rows.some(row => row.event === 'biometric-installation-completed');
  if (!recorded && !first.some(row => row.State.Status === 'created')) return inventory;
  const history = signedStageHistory(options, (original, worker) => {
    required(first.length === original.carriers.length);
    // checkCreatedIdentity below enforces unique services and pins IDs,
    // images and API build IDs on every subsequent observation.
    for (const row of first) {
      const service = row.Config.Labels['com.docker.compose.service'];
      const carrier = original.carriers.find(item => item.service === service);
      required(carrier && carrier.image === row.Image &&
        (service === 'backend' ? row.Image === worker.image :
          original.readers.some(item => item.service === service && item.image === row.Image &&
            item.buildId === row.Config.Labels['io.sabalan.browser.build-id'])));
    }
  });
  const prior = history();
  checkCreatedIdentity(first, prior.stagedFleetSha256);
  return () => {
    required(registryPresent() && isDeepStrictEqual(history(), prior));
    const readers = readerRows();
    checkCreatedIdentity(readers, prior.stagedFleetSha256);
    return {...readerInventory(readers), staged: prior};
  };
}

export function inventory() {
  const rows = readerRows();
  required(rows.every(row => ['running','exited'].includes(row.State.Status)));
  return readerInventory(rows);
}

function readerInventory(rows) {
  const backend = rows.find(row => row.Config.Labels['com.docker.compose.service'] === 'backend');
  const base = backend.Config.Env.filter(line => line.startsWith('BIOMETRIC_WORKSTATIONS_JSON='));
  required(base.length === 1);
  return {rows, expectedIds: rows.map(row => row.Id), baseJson: base[0].slice('BIOMETRIC_WORKSTATIONS_JSON='.length)};
}

export function deploymentSettings() {
  required(!process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE && !process.env.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256 &&
    !process.env.DEPLOYMENT_QA_NATIVE_READBACK && verifyProtectedErpTarget(repository, envFile).qaPlanSha256 === null);
  const bytes = readPinnedContent(envFile, undefined, {maximum: 1024 ** 2});
  const lines = bytes.toString().split(/\r?\n/);
  function setting(key) {
    const matches = lines.filter(line => line.startsWith(key + '='));
    required(matches.length === 1);
    const value = matches[0].slice(key.length + 1);
    required(/^[A-Za-z0-9._/-]+$/.test(value));
    return value;
  }
  const root = key => path.resolve(repository, setting(key));
  const secretRoot = root('DEPLOYMENT_SECRET_DIR');
  const remote = root('DEPLOYMENT_REMOTE_MOUNT_HOST');
  required(remote === '/mnt/sabalanerp-independent-recovery' && fs.realpathSync(remote) === remote);
  function credential(name, privateKey) {
    const file = path.join(secretRoot, name);
    const raw = readPinnedContent(file, undefined, {maximum: 65536});
    if (privateKey) required(!(fs.lstatSync(file).mode & 0o077));
    const text = raw.toString().trim();
    required(text.length >= 32 && !/REPLACE|CHANGE_ME|UNCONFIGURED/.test(text));
    return text;
  }
  return {
    reports: root('DEPLOYMENT_REPORT_DIR_HOST'), remote, backupHost: setting('DEPLOYMENT_BACKUP_HOST'),
    assertRegistryDisabled() {
      required(process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR === undefined &&
        !lines.some(line => /^\s*(?:export\s+)?BIOMETRIC_WORKSTATION_REGISTRY_DIR\b/.test(line)));
    },
    composeBase() {
      const key = 'BIOMETRIC_WORKSTATIONS_JSON';
      const entries = lines.filter(line => /^\s*(?:export\s+)?BIOMETRIC_WORKSTATIONS_JSON\s*=/.test(line));
      required(entries.length === 1 && entries[0].startsWith(key + '='));
      const raw = entries[0].slice(key.length + 1);
      const value = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
      required(value.startsWith('{') && value.endsWith('}') &&
        (process.env[key] === undefined || process.env[key] === value));
      return value;
    },
    check: () => required(readPinnedContent(envFile, sha(bytes), {maximum: 1024 ** 2}).equals(bytes)),
    checkpointStorage: {
      readSecret(name) {
        required(name === 'DEPLOYMENT_LOCAL_ROLLBACK_KEY');
        return credential('local-rollback-key', true);
      },
      readConfiguredFile(name) {
        required(name === 'DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY');
        return credential('remote-recovery-public.pem', false);
      },
    },
  };
}

// Read-only legacy-base comparison before requesting Maintenance. The
// runner obtains the inventory itself. No approval or mutation is issued.
export async function nativePc03Owner() {
  const argv = process.argv.slice(1);
  const [runner, command, root, sessionPath, deploymentId, releaseId, targetCommit, phase, maintenanceSha256] = argv;
  required(process.platform === 'linux' && process.geteuid() === 0 &&
    isDeepStrictEqual(process.execArgv, ['--input-type=module']) && argv.length === 9 &&
    runner === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)) &&
    command === 'pc03-preflight' && root === repository && phase === 'LEASE_ACQUIRED' &&
    sessionPath === repository + '/reports/deploy/active-deployment-session.json' &&
    deploymentId === 'deploy-' + releaseId && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) &&
    /^[a-f0-9]{40}$/.test(targetCommit) && digest(maintenanceSha256));
  const settings = deploymentSettings();
  const {reports} = settings;
  required(reports === path.dirname(sessionPath));
  const session = privateDocument(sessionPath, 0o600, 1024 ** 2);
  required(session.bootstrap === false && digest(session.leaseToken) && session.phase === phase &&
    session.deploymentId === deploymentId && session.releaseId === releaseId && session.targetCommit === targetCommit);
  const journal = path.join(reports, 'active-deployment.jsonl');
  const rows = readPinnedContent(journal, undefined, {maximum:8 * 1024 ** 2}).toString().trimEnd()
    .split('\n').map(line => JSON.parse(line));
  // The native acquisition owner pins exactly these two events. The
  // first heartbeat is after the Maintenance request, too late for this cut.
  const [first, acquired] = rows;
  required(rows.length === 2 && first.phase === 'PREFLIGHT' && first.event === 'deployment-prepared' &&
    !Object.hasOwn(first.details, 'protectedConfigurationRequired') &&
    !Object.hasOwn(first.details, 'protectedConfiguration') && acquired.phase === phase &&
    acquired.event === 'database-lease-acquired' && rows.every(row => row.deploymentId === deploymentId));
  const rollback = installationRollbackPin({targetCommit, maintenanceSha256}, session, first.details);
  const deadline = Date.parse(acquired.details.leaseExpiresAt);
  const installed = verifiedInstallationFiles(session, reports, rows);
  const {validateDeploymentHostJournal} = bundle('deploymentHostJournal');
  const {biometricHostIdentity} = bundle('biometricRegistryRecovery');
  const lock = biometricHostIdentity();
  const state = configurationState(reports);
  const store = activeStore(databaseIdentity(), session);
  const guard = async () => {
    required(biometricHostIdentity() === lock && isDeepStrictEqual(process.argv.slice(1), argv) &&
      isDeepStrictEqual(privateDocument(sessionPath, 0o600, 1024 ** 2), session) &&
      isDeepStrictEqual(await validateDeploymentHostJournal(journal), rows) &&
      (await store.findActive()).leaseExpiresAt.getTime() === deadline && deadline > Date.now() + 30000);
    settings.check();
    settings.assertRegistryDisabled();
    required(!state.current() && [registrySource, path.join(reports, 'biometric-registry.prepared.json'),
      path.join(reports, 'biometric-reader-drain-' + deploymentId + '.json'),
      path.join(repository, '.deploy-state/biometric-configuration.json')]
      .every(file => !fs.lstatSync(file, {throwIfNoEntry:false})));
    required(isDeepStrictEqual(verifiedInstallationFiles(session, reports, rows), installed));
  };
  await guard();
  return Object.freeze({guard, rollback, anchor:acquired.hash, maintenanceSha256, composeBase:settings.composeBase});
}

// A deployment checkpoint or carrier decision cannot authorize registration.
// Only a distinct live add owner can supply the independently approved pin,
// reader inventory, custody and generation-two preparation callbacks. No
// launcher issues this authority until the registration gates are installed.
export async function registerNativePc03(owner, frame, bindingSha256) {
  let input;
  try {
    const workstationId = 'SABALAN-ACCOUNTING-PC03';
    required(liveOwners.has(owner) && owner.action === 'add' && owner.workstationId === workstationId &&
      digest(bindingSha256) && owner.bindingSha256 === bindingSha256);
    const {bindPc03Registration, consumePc03Frame} = await import('./biometric-pc03.mjs');
    let bound;
    consumePc03Frame(frame, provisioningJson => {
      bound = bindPc03Registration({baseJson:owner.baseJson, provisioningJson, bindingSha256,
        inventory:owner.inventory});
      input = Buffer.from(provisioningJson);
    });
    const guard = async () => required(liveOwners.has(owner) && await owner.assertOwnership() === true);
    await guard();
    const settings = deploymentSettings();
    required(settings.reports === owner.reports && settings.composeBase() === owner.baseJson);
    const state = configurationState(owner.reports);
    const original = state.current();
    required(original?.generation === 1 && digest(original.recoveryReference));
    const {registry, recovery} = owner;
    const base = registry.parseRegistryBase(owner.baseJson);
    async function readback(verify, expected) {
      await guard();
      const {expectedIds, rows} = await owner.inspectFleet();
      verifyBiometricFleet(registry, base, expectedIds, rows);
      const entries = registry.readRegistry(registrySource, base, true);
      verify({rows, entries});
      for (const row of rows) verifyRunningBind(row);
      required(isDeepStrictEqual(registry.readRegistry(registrySource, base, true), entries));
      settings.check();
      required(isDeepStrictEqual(state.current(), expected));
      await guard();
    }
    await readback(bound.verifyEmpty, original);
    const controller = {async withProtectedLease(action, id, work) {
      required(action === 'add' && id === workstationId);
      await guard();
      return work(owner);
    }};
    const result = await runProtectedBiometricOperation(controller, registry, recovery, 'add',
      {workstationId, transportKeyId:'transport-v1', input});
    required(result.operationId === owner.operationId && result.generation === 2 &&
      digest(result.recoveryReference) && result.recoveryReference !== original.recoveryReference &&
      result.reference === result.recoveryReference && digest(result.journalAnchor));
    await readback(bound.verifyPublished, {generation:2, recoveryReference:result.recoveryReference});
  } catch {
    // Includes uncertain post-publication outcomes. Reconcile before retry.
    throw new Error('BIOMETRIC_PC03_REGISTRATION_UNPROVEN');
  } finally {
    if (Buffer.isBuffer(frame)) frame.fill(0);
    input?.fill(0);
  }
}

export function withVerifiedDeploymentOwner(request, work) {
  return withHost(request, work, false);
}

export function withComposeOwner(request, work) {
  return withHost(request, work, true);
}

const pc03Lease = Symbol();

// Only for the pinned private operator after release completion. No CLI route.
// Expects the standard installationRequest identity with command register-pc03,
// action add and phase LEASE_ACQUIRED. The separate session must name the
// completed release and commit, with its own deployment ID, token, active
// journal, maintenance binding and purpose biometric-pc03. The lease owner
// retains responsibility for denial audit, interruption recovery and closure.
export async function registerPc03UnderLease(request, frame, bindingSha256) {
  try {
    const identity = installationRequest(request);
    required(identity.command === 'register-pc03' && identity.action === 'add' &&
      identity.phase === 'LEASE_ACQUIRED' && digest(bindingSha256) &&
      Buffer.isBuffer(frame) && frame.length > 0 && frame.length <= 4096);
    await withHost(identity, {frame, bindingSha256}, pc03Lease);
  } catch {
    throw new Error('BIOMETRIC_PC03_REGISTRATION_UNPROVEN');
  } finally { if (Buffer.isBuffer(frame)) frame.fill(0); }
}

const firstInstall = Symbol();
const releaseRender = Symbol();
const releaseStage = Symbol();
const inspectInstall = Symbol();
const inspectEarly = Symbol();
const reconcilePointer = Symbol();
let activeInstallationCheck = false;
const installationGate = new AsyncLocalStorage();
const installers = new WeakSet();

// Match protected-configuration.rollbackBinding, including its sorted role order.
// The rollback image set is narrower than the independently measured inventory.
function installationRollbackPin(request, session, first) {
  if (request.command === 'installation-preflight') {
    required(session === null && first === undefined);
    return null;
  }
  const {maintenanceImages, controlImage, rollbackReleaseSet: images} = session;
  required(isDeepStrictEqual(maintenanceImages, first.maintenanceImages) &&
    maintenanceImages.planSha256 === request.maintenanceSha256 &&
    maintenanceImages.content.applicationCommit === request.targetCommit &&
    typeof controlImage === 'string' && /^sha256:[a-f0-9]{64}$/.test(controlImage) &&
    maintenanceImages.content.images.backend.image === controlImage &&
    isDeepStrictEqual(maintenanceImages.content.target, {composeFile: 'docker-compose.prod.yml', qaPlanSha256: null}) &&
    session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only');
  const roles = ['backend','frontend','nginx','postgres'];
  if (Object.hasOwn(images, 'clamav')) roles.push('clamav');
  roles.sort();
  required(isDeepStrictEqual(Object.keys(images).sort(), roles) &&
    roles.every(role => typeof images[role] === 'string' && /^sha256:[a-f0-9]{64}$/.test(images[role])) &&
    (!Object.hasOwn(first, 'rollbackRuntimeBackendImage') || first.rollbackRuntimeBackendImage === images.backend));
  return sha(JSON.stringify(roles.map(role => [role, images[role]])));
}

// Wire order is significant. Paths are relative to the installed host pack.
// A digest identifies an entry point only, never its operational readiness.
const installationExecutors = Object.freeze({
  custody: 'backend/dist/services/biometricRegistryRecovery.js',
  earlyRecovery: 'deploy/scripts/protected-configuration.mjs',
  interruptionRecovery: 'deploy/scripts/biometric-registry-host.mjs', // Pointer repair only.
  carrierStaging: 'deploy/scripts/biometric-registry-host.mjs',
  generationOneHandoff: 'deploy/scripts/protected-configuration.mjs',
  enrolledRollback: 'deploy/scripts/biometric-registry-host.mjs',
  publicationGates: 'deploy/scripts/erp_sms_gate_owner.py',
});

function authenticatedHandoff(proof, request, rollbackReleaseSetSha256) {
  const {manifest, recoveryHandoff, expiresAt} = proof;
  const ordered = {format: 'sabalan-biometric-recovery-handoff/v1', maintenanceSha256: request.maintenanceSha256};
  for (const role of Object.keys(installationExecutors)) {
    required(digest(manifest?.[role]));
    ordered[role] = manifest[role];
  }
  required(isDeepStrictEqual(manifest, ordered) && sha(JSON.stringify(ordered)) === recoveryHandoff &&
    proof.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
    proof.independentAdmission === request.approvalSha256 && expiresAt > Date.now() + 30000);
  return Object.freeze({request, rollbackReleaseSetSha256, recoveryHandoff, expiresAt,
    readerCustodySha256:proof.readerCustodySha256,
    manifest: Object.freeze(structuredClone(manifest))});
}

function initialInstallationFiles(request) {
  required(request.command === 'installation-preflight' && process.argv.length === 12 &&
    process.argv[1] === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)));
  const raw = readPinnedContent(process.argv[11], request.maintenanceSha256,
    {privatePlan:true, maximum:8 * 1024 ** 2});
  const plan = JSON.parse(raw);
  required(isDeepStrictEqual(plan.target, {composeFile:'docker-compose.prod.yml', qaPlanSha256:null}));
  return installationFilesFromPlan(plan, true, true);
}

function requireInstallationRecovery(handoff, {session, reports, rows, closureSha256, recoveryReadySha256}) {
  // Preflight authenticates the launcher's original plan. All later
  // phases must use the persisted Maintenance record and original journal.
  if (session === null) {
    required(rows.length === 0 && handoff.rollbackReleaseSetSha256 === null);
    const installed = initialInstallationFiles(handoff.request);
    for (const [role, name] of Object.entries(installationExecutors)) {
      if (name !== null) required(installed.get(name) === handoff.manifest[role]);
    }
    required(installed.get('deploy/scripts/protected-configuration.mjs') === handoff.manifest.earlyRecovery);
  } else {
    required(installationRollbackPin(handoff.request, session, rows[0].details) === handoff.rollbackReleaseSetSha256);
    if (handoff.request.command !== 'installation-inventory') required(digest(recoveryReadySha256));
    if (session.phase === 'TRAFFIC_BLOCKED') required(closureSha256 === undefined);
    else required(digest(closureSha256) && closureSha256 === readerClosure(rows, session));
    const {command, installation} = handoff.request;
    const drainRecovery = command === 'installation-drain' || command === 'installation-drain-recover';
    const installed = verifiedInstallationFiles(session, reports, rows, drainRecovery, true);
    if (drainRecovery) {
      // Bind the original admission and its recovery to the same installed
      // entry point. This cannot qualify later recovery after replacement.
      required(session.phase === 'TRAFFIC_BLOCKED' && installation === null &&
        process.argv[1] === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)) &&
        installed.get('deploy/scripts/protected-configuration.mjs') === handoff.manifest.earlyRecovery);
    }
    for (const [role, name] of Object.entries(installationExecutors)) {
      if (name !== null) required(installed.get(name) === handoff.manifest[role]);
    }
    // The pinned controller compares two live censuses and returns only
    // verification status. This command never proves operational readiness.
    if (handoff.request.command === 'installation-drain-recovery-check') {
      required(session.phase === 'TRAFFIC_BLOCKED' && handoff.request.installation === null &&
        process.argv[1] === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)));
      return handoff;
    }
    required(Object.values(installationExecutors).every(name => name !== null),
      'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
  }
  // Both administrative channels must agree on the independently restored
  // reader definitions before traffic can close. The preview is never a
  // replacement for the later heartbeat-bound inventory and checkpoint.
  const scope = privateDocument('/etc/sabalan-runtime/biometric-reader-observation.json',0o400,16384);
  const {initialMemberSha256,readerRecovery:e,maintenanceSha256,approvalSha256} = scope;
  const custody = {format:'sabalan-biometric-installation-recovery/v1',approvalSha256,
    maintenanceSha256,initialMemberSha256,readerRecovery:e,legacy:null};
  required(scope.format === 'sabalan-biometric-reader-observation/v1' && scope.legacyCheckpoint === null &&
    handoff.readerCustodySha256 === sha(JSON.stringify(custody)) &&
    approvalSha256 === handoff.request.approvalSha256 && maintenanceSha256 === handoff.request.maintenanceSha256 &&
    [scope.rollbackInventory,initialMemberSha256,e.restoreSha256,e.readbackSha256].every(digest) &&
    e.format === 'sabalan-biometric-reader-recovery/v1' && e.readbackSha256 !== e.restoreSha256 &&
    e.inventorySha256 === null && e.workerDefinitionSha256 === null && e.executorSha256 === handoff.manifest.earlyRecovery &&
    ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackInventory'].every(key=>scope[key] === e[key]) &&
    isDeepStrictEqual(process.argv.slice(5,8),[e.deploymentId,e.releaseId,e.targetCommit]) &&
    e.carriers.length === 2 && e.carriers.every(c=>c.status === 'running' && c.health === 'healthy' && c.registry === 'absent') &&
    (session === null || e.rollbackReleaseSetSha256 === handoff.rollbackReleaseSetSha256) &&
    handoff.expiresAt > Date.now()+30000, 'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
  return true;
}

const inventoryEvent = 'biometric-reader-inventory';
const drainEvent = 'biometric-readers-drained';

// Hash exactly the details written by the public controller. Neither a
// policy digest nor a later heartbeat can substitute for this journal cut.
function readerClosure(rows, session) {
  const one = predicate => {
    const matches = rows.filter(predicate);
    required(matches.length === 1);
    return matches[0];
  };
  const transition = phase => one(row => row.event === 'phase-transition' && row.phase === phase);
  const blocked = transition('TRAFFIC_BLOCKED'), drained = transition('SERVICES_DRAINED');
  const entry = one(row => row.event === inventoryEvent), closure = one(row => row.event === drainEvent);
  for (const [row, after] of [[entry, blocked], [closure, entry]]) {
    const beat = rows[row.sequence - 2];
    required(row.deploymentId === session.deploymentId && row.phase === blocked.phase &&
      beat.phase === row.phase && beat.event === 'lease-heartbeat' && beat.sequence > after.sequence &&
      beat.hash === row.previousHash && Date.parse(row.at) >= Date.parse(beat.at) &&
      Date.parse(row.at) < Date.parse(beat.details.leaseExpiresAt));
  }
  const {inventory, inventorySha256, rollbackInventory, independentReadback} = entry.details;
  const d = closure.details;
  required(closure.sequence < drained.sequence && inventory.heartbeat === entry.previousHash &&
    inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
    ['deploymentId','releaseId','targetCommit'].every(key => inventory[key] === session[key]) &&
    inventory.maintenanceSha256 === session.maintenanceImages.planSha256 &&
    inventory.previousBackend === session.rollbackReleaseSet.backend && inventory.candidateBackend === session.controlImage &&
    inventorySha256 === sha(JSON.stringify(inventory)) && d.inventorySha256 === inventorySha256 &&
    d.rollbackInventory === rollbackInventory && d.heartbeat === closure.previousHash &&
    d.heartbeat !== inventory.heartbeat && d.independentReadback !== independentReadback &&
    [rollbackInventory, independentReadback, d.descendantClosureSha256, d.sqlQuietSha256, d.independentReadback].every(digest) &&
    Array.isArray(d.terminalClaims) && d.terminalClaims.length > 0 && d.terminalClaims.length === inventory.carriers.length &&
    new Set(d.terminalClaims).size === d.terminalClaims.length && d.terminalClaims.every(digest) &&
    isDeepStrictEqual(Object.keys(d), ['heartbeat','inventorySha256','rollbackInventory','terminalClaims',
      'descendantClosureSha256','sqlQuietSha256','independentReadback']));
  for (const cut of rows.filter(row => row.event === 'biometric-installation-prepared'))
    required(cut.details.rollbackInventory === rollbackInventory);
  return sha(JSON.stringify(d));
}

function recordedReaders(rows, request, session, approval, capturing = false) {
  const entries = rows.filter(row => row.event === inventoryEvent);
  const transitions = phase => rows.filter(row => row.event === 'phase-transition' && row.phase === phase);
  const blocked = transitions('TRAFFIC_BLOCKED'), drained = transitions('SERVICES_DRAINED');
  const beforeDrain = request.phase === 'TRAFFIC_BLOCKED';
  required(entries.length === 1 && blocked.length === 1 && drained.length === Number(!beforeDrain));
  const entry = entries[0], prior = rows[entry.sequence - 2];
  const {inventory, inventorySha256, rollbackInventory, independentReadback} = entry.details;
  required(entry.phase === 'TRAFFIC_BLOCKED' && prior.sequence > blocked[0].sequence &&
    prior.phase === entry.phase && prior.event === 'lease-heartbeat' && entry.previousHash === prior.hash &&
    Date.parse(entry.at) >= Date.parse(prior.at) && Date.parse(entry.at) < Date.parse(prior.details.leaseExpiresAt) &&
    (capturing ? entry === rows.at(-1) && prior.hash === request.heartbeat :
      entry.sequence < (beforeDrain ? rows.at(-1) : drained[0]).sequence) &&
    isDeepStrictEqual(entry.details, {inventory, inventorySha256, rollbackInventory, independentReadback}) &&
    [inventorySha256, rollbackInventory, independentReadback, inventory.priorWorker, inventory.publicationSha256].every(digest) &&
    inventorySha256 === sha(JSON.stringify(inventory)) && inventorySha256 === approval.inventorySha256 &&
    rollbackInventory === approval.rollbackInventory &&
    inventory.format === 'sabalan-biometric-reader-inventory/v1' && inventory.heartbeat === prior.hash &&
    ['deploymentId','releaseId','targetCommit','maintenanceSha256'].every(key => inventory[key] === request[key]) &&
    inventory.rollbackReleaseSetSha256 === approval.rollbackReleaseSetSha256 &&
    inventory.previousBackend === session.rollbackReleaseSet.backend && inventory.candidateBackend === session.controlImage);
  const services = new Map([['backend', inventory.previousBackend]]);
  for (const {service, buildId, image} of inventory.readers) {
    required(typeof buildId === 'string' && /^sha256:[a-f0-9]{64}$/.test(image));
    if (service === 'backend') required(image === inventory.previousBackend);
    else required(service === 'backend-api-' + sha(buildId).slice(0,48) && !services.has(service));
    services.set(service, image);
  }
  required(inventory.readers.length && new Set(inventory.carriers.map(c => c.id)).size === services.size &&
    isDeepStrictEqual(inventory.carriers.map(c => c.service), [...services.keys()].sort()) &&
    inventory.carriers.every(c => c.status === 'running' && (c.health === 'healthy' || closedPredecessor(c)) && c.image === services.get(c.service) &&
      [c.id, c.activeClaimSha256, c.instanceSha256, c.lifetimeSha256, c.mountsSha256].every(digest)) &&
    inventory.carriers[0].activeClaimSha256 === inventory.priorWorker);
  if (!beforeDrain) required(approval.closureSha256 === readerClosure(rows, session));
  return inventory;
}

// Read-only preparation at MUTATION_STARTED. The old Worker has already
// drained. Its claim identifies the predecessor, never a new launch grant.
async function prepareInstallationReaders({session, rows, reports, request, pin, settings, approval, stagingPlan}, privateApis) {
  const {deploymentId, maintenanceImages, rollbackReleaseSet} = session;
  required(/^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) && request.command === 'installation-stage' &&
    request.phase === 'MUTATION_STARTED' && session.phase === request.phase);
  const record = readMaintenanceRecord(path.join(reports, 'maintenance-images-' + deploymentId + '.json'), maintenanceImages);
  const binding = validateMaintenanceResume(session, rows[0], record, maintenanceImages);
  required(isDeepStrictEqual(binding, maintenanceImages) && binding.content.inquirySourceCommit === null &&
    installationRollbackPin(request, session, rows[0].details) === approval.rollbackReleaseSetSha256);
  const plan = JSON.parse(Buffer.from(record.planRawBase64, 'base64').toString('utf8'));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const file of ['deploy/scripts/erp-api-carrier.mjs','deploy/scripts/browser-routing-store.mjs',
    'deploy/scripts/protected-configuration.mjs','deploy/scripts/deploy.sh',
    'backend/dist/services/biometricWorkstationRegistry.js',
    'deploy/scripts/browser-release-routing.mjs','deploy/scripts/biometric-registry-binding.mjs',
    'deploy/scripts/biometric-registry-host.mjs','deploy/scripts/biometric-worker-candidate-input.mjs',
    'backend/scripts/maintenance-image-binding.mjs']) {
    const expected = plan.operations.files[file];
    required(digest(expected));
    readPinnedContent(path.join(root, file), expected);
  }
  const {BrowserRoutingStore} = await import('./browser-routing-store.mjs');
  const {compileBrowserApiBindings, erpApiService} = await import('./browser-release-routing.mjs');
  const {createdErpApiCarrierPlan,verifyApiSlotInventory} = await import('./erp-api-carrier.mjs');
  settings.check();
  const registry = bundle('biometricWorkstationRegistry');
  registry.parseRegistryBase(settings.composeBase());
  const routing = new BrowserRoutingStore({directory: path.join(repository, '.deploy-state/erp-blue-green/publications')});
  const head = await routing.readPublication();
  await routing.readErpFrontendHistory();
  const {builds, apiBindings, current, legacy} = head.registry;
  const owners = compileBrowserApiBindings(Object.fromEntries(builds.map(build => [build.id, build])), apiBindings);
  required(Object.hasOwn(owners, current.erp) && Object.hasOwn(owners, legacy.erp) &&
    (head.rollbackBuildId === null || Object.hasOwn(owners, head.rollbackBuildId)));

  const coordination = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  const claimAt = directory => {
    const claim = privateDocument(path.join(directory, 'deployment-runtime-native.json'), 0o600, 16384);
    required(claim.format === 'sabalan-runtime-native/v1' && claim.phase === 'QUIESCENT' &&
      claim.nativeReaped === true && claim.databaseQuiet === true && claim.nativeStatus === 0 &&
      digest(claim.activeClaimSha256) && claim.clusterIdentifier === pin.systemIdentifier &&
      claim.initialDatabase.name === 'sabalanerp' && claim.initialDatabase.oid === pin.databaseOid);
    return claim;
  };
  const backend = claimAt(coordination);
  const command = ['sh', 'scripts/start-backend.sh'];
  required(backend.role === 'standalone' && backend.commandSha256 === sha(JSON.stringify(command) + '\n') &&
    isDeepStrictEqual(backend.connection, {host: '/run/sabalan-postgres', port: 5432, user: 'sabalan_application_runtime'}));
  const slots = path.join(coordination, 'erp-api');
  const expectedSlots = [];
  const prior = recordedReaders(rows, request, session, approval);
  const predecessor = prior.carriers.find(item => item.service === 'backend');
  const cut = rows.find(row => row.event === 'biometric-installation-prepared');
  required(cut?.hash === request.installation && cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    ['legacyCheckpoint','rollbackInventory','independentReadback'].every(key =>
      digest(approval[key]) && cut.details[key] === approval[key]) &&
    predecessor?.activeClaimSha256 === backend.activeClaimSha256 && predecessor.image === rollbackReleaseSet.backend &&
    binding.content.applicationCommit === request.targetCommit && binding.content.images.backend.image === prior.candidateBackend);
  const {readers: definitions, ...pins} = stagingPlan;
  const installationRequestSha256 = sha(JSON.stringify(Object.keys(request).sort().map(key => [key, request[key]])));
  required(approval.binding.installationRequestSha256 === installationRequestSha256 &&
    approval.binding.heartbeat === rows.at(-1).hash && approval.binding.installation === cut.hash &&
    approval.expiresAt > Date.now() + 30000 && digest(approval.recoveryReadySha256) &&
    Array.isArray(definitions) && definitions.length === prior.carriers.length &&
    isDeepStrictEqual(pins, {installationRequestSha256, installation: cut.hash,
      inventorySha256: sha(JSON.stringify(prior)), closureSha256: readerClosure(rows, session),
      maintenanceSha256: binding.planSha256, rollbackReleaseSetSha256: approval.rollbackReleaseSetSha256,
      recoveryHandoff: approval.recoveryHandoff, legacyCheckpoint: cut.details.legacyCheckpoint,
      rollbackInventory: cut.details.rollbackInventory, independentReadback: cut.details.independentReadback,
      recoveryReadySha256: approval.recoveryReadySha256}));
  const worker = Object.freeze({
    image: binding.content.images.backend.image, buildId: null, commit: binding.content.applicationCommit,
    role: backend.role, command: Object.freeze(['sh', 'scripts/with-backend-control-ownership.sh', ...command]),
    coordination, socket: backend.connection.host, predecessor,
  });
  // The candidate remains bound to the maintenance plan. First install
  // the read-only registry on the published release in its existing slot.
  const enrolledWorker = Object.freeze({...worker, ...enrollmentWorker(prior, approval.validFrom)});
  const apiPlans = [];
  const terminalClaims = [sha(JSON.stringify(backend))];
  const readers = [];
  for (const owner of Object.values(owners)) {
    const service = erpApiService(owner);
    if (service === 'backend') {
      required(owner.slotId === 'backend_single' && owner.image === rollbackReleaseSet.backend);
    } else {
      const slot = sha(owner.buildId);
      expectedSlots.push(slot);
      const claim = claimAt(path.join(slots, slot));
      const carrier = prior.carriers.find(item => item.service === service);
      const api = createdErpApiCarrierPlan({binding: owner, priorWorker: backend.activeClaimSha256, claim, carrier});
      required(api.service === service);
      privateApis?.set(service, {binding:owner, claim});
      apiPlans.push(api);
      terminalClaims.push(api.predecessor.terminalClaimSha256);
    }
    readers.push({service, buildId: owner.buildId, image: owner.image});
  }
  // An unaccounted slot may be an unpromoted candidate or a retained reader.
  // Never infer that a missing publication authorizes retiring it.
  if (fs.lstatSync(slots, {throwIfNoEntry: false})) {
    verifyApiSlotInventory(slots,expectedSlots);
  } else required(!expectedSlots.length);
  required(isDeepStrictEqual(await routing.readPublication(), head));
  await routing.readErpFrontendHistory();
  settings.check();
  required(isDeepStrictEqual(terminalClaims, rows.find(row => row.event === drainEvent).details.terminalClaims));
  const observed = {publicationSha256: head.publicationSha256, rollbackBuildId: head.rollbackBuildId, readers,
    priorWorker: backend.activeClaimSha256, previousBackend: rollbackReleaseSet.backend,
    candidateBackend: binding.content.images.backend.image};
  required(Object.keys(observed).every(key => isDeepStrictEqual(observed[key], prior[key])));
  // Inventory is service-sorted, whereas the terminal journal is Worker first
  // followed by publication order. Join by service, never by terminal index.
  const registryBind = {type: 'bind', source: registrySource, target: registryTarget, read_only: true,
    bind: {create_host_path: false, propagation: 'rprivate'}};
  for (const [index, old] of prior.carriers.entries()) {
    const definition = definitions[index];
    const standalone = old.service === 'backend';
    const target = standalone ? enrolledWorker : apiPlans.find(api => api.service === old.service);
    required(target && Array.isArray(definition.prior.mounts) && isDeepStrictEqual(definition, {
      service: old.service, name: standalone ? '/sabalanerp-backend-1' : target.name, buildId: target.buildId,
      cmd: target.command, network: standalone ? definition.network : target.networkMode,
      entrypoint: definition.entrypoint,
      prior: {id: old.id, image: old.image, mounts: definition.prior.mounts, mountsSha256: old.mountsSha256,
        lifetimeSha256: old.lifetimeSha256, restart: definition.prior.restart, activeClaimSha256: old.activeClaimSha256,
        terminalClaimSha256: standalone ? terminalClaims[0] : target.predecessor.terminalClaimSha256},
      staged: {image: target.image, restart: 'no', status: 'created', registry: registryBind},
    }));
    // The full mount projection, restart, network and entrypoint are matched
    // against the still-present stopped container before any staging boundary.
    preservedReaderMounts({Mounts: definition.prior.mounts}, old, false);
  }
  // Bind the new Worker's interpolation to the saved plan and installed
  // image before comparing the two censuses. No previous runtime secrets
  // or pre-migration database identity are carried into this projection.
  let candidateInputs;
  if (observed.candidateBackend !== observed.previousBackend) {
    const {candidateWorkerComposeInputs} = await import('./biometric-worker-candidate-input.mjs');
    const images = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
      'image','inspect',observed.candidateBackend]));
    required(images.length === 1);
    candidateInputs = candidateWorkerComposeInputs({session, rows, request, pin}, record, worker, images[0]);
    settings.check();
  }
  return {...observed, worker, enrolledWorker, terminalClaims, apiPlans: Object.freeze(apiPlans), predecessors: prior.carriers,
    definitions, ...(candidateInputs ? {candidateInputs} : {})};
}

function preservedReaderMounts(row, predecessor, staged) {
  const mounts = row.Mounts.filter(m => m.Destination !== registryTarget);
  required(mounts.length === row.Mounts.length - Number(staged) &&
    new Set(row.Mounts.map(m => m.Destination)).size === row.Mounts.length);
  const tuples = mounts.map(m => [m.Type, m.Name ?? null, m.Source ?? null,
    m.Destination, m.RW, m.Mode ?? null, m.Propagation ?? null]);
  const matches = rows => sha(JSON.stringify(rows.map(t => sha(JSON.stringify(t))).sort())) === predecessor.mountsSha256;
  // The checkpoint commits to absolute sources. It cannot authorize a
  // different release directory just because the destination is unchanged.
  required(matches(tuples) || (staged && predecessor.service === 'backend' &&
    matches(priorWorkerTuples(row.HostConfig, tuples))));
}

function inspectCreatedWorker(row, worker) {
  const {Config: config, HostConfig: host, Mounts: mounts} = row;
  const names = config.Env.map(line => line.split('=', 1)[0]);
  required(row.Id !== worker.predecessor.id && row.Name === '/sabalanerp-backend-1' &&
    config.Labels['io.sabalan.performance.source-commit'] === worker.commit &&
    !Object.hasOwn(config.Labels, 'io.sabalan.browser.build-id') &&
    isDeepStrictEqual(config.Cmd, worker.command) &&
    (config.Entrypoint === null || isDeepStrictEqual(config.Entrypoint, ['docker-entrypoint.sh'])) &&
    !host.PidMode && !host.Init && host.Privileged === false &&
    Object.keys(row.NetworkSettings.Networks).every(name => name === host.NetworkMode) &&
    new Set(names).size === names.length && !names.some(name =>
      name.startsWith('ERP_API_') || name.startsWith('DEPLOYMENT_SMS_') ||
      ['SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256','DEPLOYMENT_LEASE_TOKEN'].includes(name)) &&
    (!names.includes('BACKEND_RUNTIME_ROLE') || config.Env.includes('BACKEND_RUNTIME_ROLE=' + worker.role)) &&
    config.Env.includes('APP_COMMIT=' + worker.commit) &&
    config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1'));
  // Match native_postgres_transport.FLEET.backend and the production Compose
  // binds. The authenticated predecessor hash still covers every source and mode.
  const volumes = new Map([
    ['/app/uploads','backend_uploads'], ['/app/storage/recovery','backend_recovery'],
    ['/app/recovery-coordination','recovery_coordination'],
    ...['contracts','hr-hiring','accounting-contracts','dispatch-documents','support-tickets','performance-exports']
      .map(folder => ['/app/storage/' + folder, 'backend_storage_' + folder.replaceAll('-', '_')]),
  ]);
  const binds = new Set([worker.socket, registryTarget, '/run/sabalan-runtime',
    '/run/deployment-secrets/system-recovery-owner-public.pem','/run/deployment-secrets/partner-release-trust-public.der']);
  for (const mount of mounts) {
    const target = mount.Destination;
    if (volumes.has(target)) {
      const name = 'sabalanerp_' + volumes.get(target);
      const source = target === '/app/recovery-coordination' ? worker.coordination :
        '/var/lib/docker/volumes/' + name + '/_data';
      required(mount.Type === 'volume' && mount.Driver === 'local' && mount.Name === name &&
        mount.Source === source && mount.RW === true);
      volumes.delete(target);
    } else {
      required(binds.delete(target) && mount.Type === 'bind' && mount.RW === false && mount.Propagation === 'rprivate' &&
        (target !== worker.socket || mount.Source === worker.socket));
    }
  }
  required(!volumes.size && !binds.size);
}

// A created container has never served traffic. Only the installation boundary
// can inspect this state. Do not feed these rows to the runtime admission path.
function inspectCreatedReaders(context, plan, comparisons) {
  const gate = installationGate.getStore();
  required(gate?.live && gate.ready && gate.started && gate.inspectingCreated &&
    gate.assertOwnership === context.assertOwnership && context.request.command === 'installation-stage' &&
    context.request.phase === 'MUTATION_STARTED');
  const registry = bundle('biometricWorkstationRegistry');
  const base = registry.parseRegistryBase(context.settings.composeBase());
  registry.readRegistry(registrySource, base);
  required(fs.readdirSync(registrySource).length === 0);
  const rows = readerRows();
  const priorIds = new Set(plan.predecessors.map(item => item.id));
  required(rows.length === plan.predecessors.length && priorIds.size === rows.length);
  const expected = new Map([['backend', plan.enrolledWorker]]);
  for (const reader of plan.readers) {
    if (reader.service === 'backend') {
      required(reader.image === plan.enrolledWorker.image);
    } else {
      required(!expected.has(reader.service));
      expected.set(reader.service, reader);
    }
  }
  required(rows.some(row => row.Image === plan.previousBackend));
  const identities = rows.map(row => {
    const {HostConfig: host, Config: config} = row;
    const service = config.Labels['com.docker.compose.service'];
    const reader = expected.get(service);
    const predecessor = plan.predecessors.find(item => item.service === service);
    const definition = plan.definitions.find(item => item.service === service);
    required(definition && row.Name === definition.name && host.NetworkMode === definition.network &&
      isDeepStrictEqual(config.Cmd, definition.cmd) && isDeepStrictEqual(config.Entrypoint, definition.entrypoint));
    required(predecessor && !priorIds.has(row.Id) && digest(row.Id) &&
      reader && expected.delete(service) && row.Image === reader.image &&
      config.Labels['com.docker.compose.project'] === 'sabalanerp' &&
      config.Labels['com.docker.compose.oneoff'] === 'False');
    priorIds.add(row.Id);
    preservedReaderMounts(row, predecessor, true);
    {
      const expected = comparisons.get(service);
      required(expected && expected.id === predecessor.id && comparisons.size === plan.predecessors.length);
      const metadata = Object.fromEntries(Object.entries(config.Labels).filter(([k]) => k.startsWith('com.docker.compose.')));
      required(isDeepStrictEqual(metadata, expected.labels));
      expected.compare(row);
    }
    const values = key => config.Env.filter(line => line.startsWith(key + '=')).map(line => line.slice(key.length + 1));
    if (service === 'backend') inspectCreatedWorker(row, plan.enrolledWorker);
    else {
      const api = plan.apiPlans.find(item => item.service === service);
      required(api && row.Name === api.name && isDeepStrictEqual(config.Cmd, api.command) &&
        row.Id !== api.predecessor.id && host.NetworkMode === api.networkMode &&
        Object.entries(api.requiredLabels).every(([key, value]) => config.Labels[key] === value) &&
        Object.entries(api.requiredEnvironment).every(([key, value]) => isDeepStrictEqual(values(key), [value])));
      for (const mount of api.requiredMounts) {
        const matches = row.Mounts.filter(m => m.Destination === mount.target);
        const [actual] = matches;
        required(matches.length === 1 && actual.Type === mount.type && actual.RW === !mount.readOnly &&
          (mount.type === 'volume' ? actual.Name === mount.name :
            actual.Source === mount.source && (actual.Propagation === mount.propagation || nativeApiSlotBind(actual,service))));
      }
    }
    requireNeverStartedReader(row);
    return [row.Id, service, row.Image, reader.buildId];
  });
  required(!expected.size);
  verifyBiometricFleet(registry, base, identities.map(item => item[0]), rows);
  const stagedFleetSha256 = sha(JSON.stringify(identities.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
  return {stagedFleetSha256, rows, registry, base};
}

// Render only. Compose interpolation must preserve the entire effective
// environment. Never return the private document or Docker diagnostics.
// Private release callback. Use host-owned validators for both the rollback
// member and candidate, and never export the decrypted member or environment.
async function withReleaseStaging(context, enrollment, readEnrollment, consume) {
  const {settings, assertOwnership} = context;
  const {remote, backupHost} = settings;
  const {withReleaseMemberContext} = await import('./erp-release-member-context.mjs');
  const {workerStageLocator} = await import('./erp-worker-recovery-index.mjs');
  const recovery = bundle('biometricRegistryRecovery');
  required(context.session.phase === 'RELEASE_STARTED' && context.reports === settings.reports &&
    typeof recovery.workerRecoveryStorage === 'function' && await assertOwnership() === true);
  await assertProtectedErpRemoteMount(remote, backupHost, false);
  const mount = fs.statSync(remote);
  const mounted = async () => {
    required(await assertOwnership() === true);
    await assertProtectedErpRemoteMount(remote, backupHost, false);
    const now = fs.statSync(remote);
    required(now.dev === mount.dev && now.ino === mount.ino && now.uid === mount.uid &&
      (now.mode & 0o7777) === 0o700 && await assertOwnership() === true);
    return true;
  };
  const inventories = context.rows.filter(row => row.event === inventoryEvent);
  required(inventories.length === 1);
  const locator = workerStageLocator(inventories[0].details.inventorySha256);
  const copies = locator.retainCopies();
  await withReleaseMemberContext({
    context:{...context, assertOwnership:mounted},
    read:installationHistoryReader(remote, mount), verifier:admissionHistoryVerifier(),
    async readEnrollment() {
      await mounted();
      const result = await readEnrollment();
      required(result.staged.stagedFleetSha256 === enrollment.stagedFleetSha256);
      await mounted();
      return result;
    },
    workerStorage: guard => recovery.workerRecoveryStorage({
      localRoot:'/var/lib/sabalanerp/erp-worker-recovery',
      remoteRoot:path.join(remote, 'erp-worker-recovery'), memoryRoot:'/run/sabalan-biometric-recovery',
      localKey:settings.checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
      remotePublicKey:settings.checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY'),
    }, guard),
  }, (member, reference) => {
    required(reference === locator.reference);
    return renderReleaseWorker({...context, assertOwnership:mounted}, member, reference, enrollment,
      (bytes, identity, cut) => consume(bytes, identity, {...cut, copies}));
  });
  await mounted();
  copies();
}

async function renderReleaseWorker(context, member, workerReference, enrollment, consume) {
  const {session, settings, assertOwnership} = context;
  const {enrolledId, stagedFleetSha256, enrolledCutSha256} = enrollment;
  const {verifyReleaseEnrolledReader} = await import('./erp-release-enrolled-reader.mjs');
  required(session.phase === 'RELEASE_STARTED' && await assertOwnership() === true);
  const {withReleaseWorkerEngine} = await import('./erp-worker-release-engine.mjs');
  const registry = bundle('biometricWorkstationRegistry');
  const base = registry.parseRegistryBase(settings.composeBase());
  const verifyReaderBase = lines => {
    const prefix = 'BIOMETRIC_WORKSTATIONS_JSON=';
    const entries = lines.filter(value => value.startsWith(prefix));
    required(entries.length === 1 && isDeepStrictEqual(registry.parseRegistryBase(entries[0].slice(prefix.length)), base));
  };
  const images = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
    'image','inspect',session.controlImage]));
  required(images.length === 1 && images[0].Id === session.controlImage && await assertOwnership() === true);
  const inspect = () => {
    const rows = readerRows();
    required(verifyReleaseEnrolledReader({session, rows:context.rows, census:rows,
      enrolledId, stagedFleetSha256, enrolledCutSha256, registry, base,
      checkCreatedIdentity, preservedReaderMounts}) === enrolledId);
    const previous = rows.find(row => row.Id === enrolledId);
    required(previous?.Config.Labels['com.docker.compose.service'] === 'backend' &&
      previous.Image === session.rollbackReleaseSet.backend);
    const names = previous.Mounts.filter(m => m.Type === 'volume').map(m => m.Name).sort();
    required(names.length === 9 && new Set(names).size === names.length &&
      names.every(name => /^sabalanerp_[a-z_]+$/.test(name)));
    const docker = args => execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args]);
    const volumes = JSON.parse(docker(['volume','inspect',...names])).map(
      ({Name,Driver,Scope,Mountpoint,Options}) => ({Name,Driver,Scope,Mountpoint,Options}));
    const composeVersion = docker(['compose','version','--short']).replace(/^v/, '');
    const rollback = JSON.parse(docker(['image','inspect',session.rollbackReleaseSet.backend]));
    required(rollback.length === 1 && rollback[0].Id === previous.Image);
    return {previous, volumes, composeVersion, readers:rows, rollbackImage:rollback[0]};
  };
  const observed = inspect();
  const {verifyReleaseWorkerCreated, verifyWorkerRequestStorage} = await import('./erp-release-worker-created.mjs');
  await withReleaseWorkerEngine({context, member, workerReference, image:images[0], ...observed,
    verifyRollbackInput, verifyStagingInput, verifyReaderBase,
    verifyEnrolled({config, hostConfig, mounts, identity, registry:bind}, hash, body) {
      const row = observed.previous;
      required(identity.imageId === row.Image && identity.containerId !== row.Id && digest(hash));
      const staged = {image:row.Image, mounts, registry:bind,
        config:{...config, Env:[...config.Env, 'BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget]},
        hostConfig:{...hostConfig, RestartPolicy:{Name:'no', MaximumRetryCount:0}}};
      const labels = stagingLabels('backend', row.Image, hash, row);
      const request = JSON.parse(body);
      required(request.Image === row.Image && isDeepStrictEqual(request.Labels, labels) &&
        isDeepStrictEqual(request.Env, staged.config.Env) && isDeepStrictEqual(request.Cmd, config.Cmd) &&
        isDeepStrictEqual(request.Entrypoint, config.Entrypoint) &&
        isDeepStrictEqual(request.Healthcheck, config.Healthcheck) && request.StopTimeout === config.StopTimeout);
      verifyWorkerRequestStorage(request, row, {name:'sabalanerp-backend-1'}, hostConfig);
      verifyCreatedRestoredWorker({row, staged, expectedIdentity:identity, expectedComposeLabels:labels});
    }}, async (body, identity, archive) => {
    required(await assertOwnership() === true && isDeepStrictEqual(inspect(), observed));
    const request = JSON.parse(body);
    required(isDeepStrictEqual(request.Labels,
      stagingLabels('backend', session.controlImage, identity.configHash, observed.previous)));
    const {verifyReleaseWorkerCensus} = await import('./erp-release-worker-census.mjs');
    const bodyHash = sha(body);
    const compare = (bytes, {removedId, vacant, current, response}) => {
      required(sha(bytes) === bodyHash);
      const id = verifyReleaseWorkerCensus({session, enrollment, identity, first:observed.readers,
        removedId, vacant, current, response, checkCreatedIdentity, requireNeverStartedReader});
      if (response === null) return;
      required(digest(id));
      verifyReleaseWorkerCreated({session, archive, image:images[0], request:JSON.parse(bytes), identity, enrolledId,
        createdId:id, row:current.find(row => row.Id === id)});
      verifyBiometricFleet(registry, base, current.map(row => row.Id), current);
      return id;
    };
    const {assertFreshReleaseWorker} = await import('./erp-release-worker-record.mjs');
    const options = Object.freeze({context, enrollment, identity, workerReference});
    await assertFreshReleaseWorker(options);
    const before = () => required(isDeepStrictEqual(inspect(), observed));
    before();
    required(await assertOwnership() === true && await consume(body, identity, {compare, before, options}) === undefined &&
      sha(body) === bodyHash);
    before();
  });
  required(await assertOwnership() === true);
}

function verifyStagingInput(bytes, service, image, lines) {
  return verifyReaderRender(bytes, service, image, lines, null);
}

// Before enrollment, restoration must use the exact legacy environment and
// original storage. A registry-bound reader cannot stand in for that backup.
function verifyRollbackInput(bytes, service, image, lines, mounts) {
  required(Array.isArray(mounts) && mounts.length > 0);
  return verifyReaderRender(bytes, service, image, lines, mounts);
}

function verifyReaderRender(bytes, service, image, lines, legacy) {
  try {
    const rendered = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
      'compose','--env-file','/dev/null','-p','sabalanerp','-f','-','config','--format','json'], bytes));
    const item = rendered.services[service];
    const expected = Object.fromEntries(lines.map(line => {
      const split = line.indexOf('=');
      required(split > 0);
      return [line.slice(0,split), line.slice(split+1)];
    }));
    if (legacy) {
      required(!Object.hasOwn(expected, 'BIOMETRIC_WORKSTATION_REGISTRY_DIR'));
      const prior = new Map(legacy.map(m => [m.Destination,m]));
      required(prior.size === legacy.length && item.volumes.length === prior.size);
      for (const mount of item.volumes) {
        const old = prior.get(mount.target);
        required(old && prior.delete(mount.target) && mount.target !== registryTarget &&
          mount.type === old.Type && (mount.read_only ?? false) === !old.RW);
        if (mount.type === 'volume') {
          const volume = rendered.volumes[mount.source];
          required(volume.external === true && volume.name === old.Name);
        } else required(mount.type === 'bind' && mount.source !== registrySource &&
          mount.source === old.Source && ((mount.bind?.propagation ?? 'rprivate') === old.Propagation ||
            (mount.bind?.propagation === undefined && nativeApiSlotBind(old,service))));
      }
      required(!prior.size);
    } else required(expected.BIOMETRIC_WORKSTATION_REGISTRY_DIR === registryTarget &&
      item.volumes.filter(m => m.target === registryTarget && m.type === 'bind' &&
        m.source === registrySource && m.read_only === true && m.bind?.propagation === 'rprivate').length === 1);
    required(Object.keys(expected).length === lines.length &&
      rendered.name === 'sabalanerp' && isDeepStrictEqual(Object.keys(rendered.services), [service]) &&
      item.image === image && item.restart === 'no' && item.pull_policy === 'never' &&
      isDeepStrictEqual(item.environment, expected) && item.volumes.every(m => m.type === 'volume' ||
        m.type === 'bind' && m.bind?.create_host_path !== true));
    const [name, hash, ...extra] = execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
      'compose','--env-file','/dev/null','-p','sabalanerp','-f','-','config','--hash',service], bytes).split(/\s+/);
    required(name === service && digest(hash) && !extra.length);
    return hash;
  } catch {
    throw new Error('ERP_STAGING_INPUT_UNPROVEN');
  }
}

// Match the existing stdin-based API Compose owner. Expect a clean create,
// never inherit a historical replacement label or trust the new row's hash.
function stagingLabels(service, image, hash, previous) {
  const version = execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
    'compose','version','--short']).replace(/^v/, '');
  required(digest(hash) && version === previous.Config.Labels['com.docker.compose.version']);
  return Object.fromEntries(Object.entries({
    project:'sabalanerp', service, image, 'container-number':'1', oneoff:'False', version,
    'config-hash':hash, 'project.config_files':'-', 'project.environment_file':'/dev/null',
    'project.working_dir':repository, depends_on:'',
  }).map(([key,value]) => ['com.docker.compose.' + key, value]));
}

async function prepareStoppedWorker(context, plan, row, previousWorker, recovered, retain) {
  const {renderPreviousWorker} = await import('./erp-worker-previous-release.mjs');
  const {withWorkerStagingCompose} = await import('./erp-worker-staging-compose.mjs');
  const config = structuredClone(row.Config);
  const hostConfig = structuredClone(row.HostConfig);
  const releases = config.Env.filter(line => line.startsWith('DEPLOYMENT_RELEASE_ID='));
  required(releases.length === 1 && row.Image === plan.previousBackend && plan.enrolledWorker.image === row.Image &&
    previousWorker.backendImage === row.Image && previousWorker.containerId === row.Id &&
    previousWorker.sourceCommit === plan.enrolledWorker.commit && previousWorker.startedAt === row.State.StartedAt &&
    releases[0] === 'DEPLOYMENT_RELEASE_ID=' + previousWorker.releaseId &&
    config.Labels['io.sabalan.performance.source-commit'] === previousWorker.sourceCommit);
  context.settings.check();
  const envBytes = readPinnedContent(envFile, undefined, {maximum:1024 ** 2});
  const environmentBindSha256 = sha(envBytes);
  envBytes.fill(0);
  const {canonicalService, configHash} = renderPreviousWorker({reports:context.reports,
    releaseId:releases[0].slice('DEPLOYMENT_RELEASE_ID='.length), sourceCommit:previousWorker.sourceCommit,
    backendImage:row.Image, nginxImage:context.session.rollbackReleaseSet.nginx,
    socketGid:context.pin.socketGid, environmentBindSha256});
  required(configHash === previousWorker.configHash && configHash === config.Labels['com.docker.compose.config-hash']);
  const mounts = row.Mounts.map(m => [m.Type,m.Name ?? null,m.Source,m.Destination,m.RW,m.Mode,m.Propagation ?? null])
    .sort((a,b) => a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);
  config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget);
  hostConfig.RestartPolicy.Name = 'no';
  const staged = {image:row.Image, config, hostConfig, mounts,
    registry:plan.definitions.find(item => item.service === 'backend').staged.registry};
  let hash;
  await withWorkerStagingCompose(canonicalService, staged, bytes => {
    hash = verifyStagingInput(bytes, 'backend', row.Image, config.Env);
    required(recovered === apiRenderPin(bytes, 'backend'));
    retain('backend', row, bytes, hash);
  });
  const labels = stagingLabels('backend', row.Image, hash, row);
  context.settings.check();
  const expectedIdentity = {containerId:row.Id, imageId:row.Image};
  return {id:row.Id, labels, compare:created => verifyCreatedRestoredWorker({
    row:created, staged, expectedIdentity, expectedComposeLabels:labels})};
}

async function compareStoppedReaders(context, plan, privateApis, comparisons, previousWorker, apiPins, retain) {
  const gate = installationGate.getStore();
  required(gate?.live && gate.ready && !gate.started && digest(gate.workerReference) && !gate.inspectingCreated &&
    gate.assertOwnership === context.assertOwnership && context.request.command === 'installation-stage' &&
    context.request.phase === 'MUTATION_STARTED');
  await context.assertOwnership();
  const prior = recordedReaders(context.rows, context.request, context.session, context.approval);
  required(isDeepStrictEqual(plan.predecessors, prior.carriers) &&
    plan.apiPlans.length + 1 === prior.carriers.length &&
    Object.isFrozen(previousWorker) && previousWorker.backendImage === plan.previousBackend &&
    previousWorker.containerId === plan.worker.predecessor.id);
  const targets = new Set(['/sabalanerp-backend-1', ...plan.apiPlans.map(api => api.name)]);
  const remaining = new Map(prior.carriers.map(item => [item.id, item]));
  const rows = readerRows();
  const stoppedWorker = rows.find(row => row.Id === previousWorker.containerId);
  required(stoppedWorker && targets.size === remaining.size && rows.length === remaining.size);
  for (const row of rows) {
    const old = remaining.get(row.Id);
    const {State: state, HostConfig: host, Config: config} = row;
    required(old && remaining.delete(row.Id) && row.Image === old.image &&
      config.Labels['com.docker.compose.service'] === old.service &&
      config.Labels['com.docker.compose.project'] === 'sabalanerp' &&
      config.Labels['com.docker.compose.oneoff'] === 'False' &&
      state.Status === 'exited' && state.Pid === 0 && state.ExitCode === 0 && state.Error === '' &&
      state.Running === false && state.Restarting === false && state.Paused === false &&
      state.Dead === false && state.OOMKilled === false && host.AutoRemove === false && host.Privileged === false &&
      sha(JSON.stringify([state.StartedAt, row.RestartCount])) === old.lifetimeSha256);
    preservedReaderMounts(row, old, false);
    const definition = plan.definitions.find(item => item.service === old.service);
    required(definition && definition.name === row.Name && definition.network === host.NetworkMode &&
      (host.NetworkMode === 'sabalanerp_app_network' || (old.service === 'backend' && host.NetworkMode === 'none')) &&
      !host.PidMode && !host.Init && host.PublishAllPorts === false && !Object.keys(host.PortBindings ?? {}).length &&
      ['no','unless-stopped'].includes(host.RestartPolicy.Name) && host.RestartPolicy.MaximumRetryCount === 0 &&
      definition.prior.restart === host.RestartPolicy.Name && isDeepStrictEqual(definition.cmd, config.Cmd) &&
      isDeepStrictEqual(definition.entrypoint, config.Entrypoint) &&
      (config.Entrypoint === null || isDeepStrictEqual(config.Entrypoint, ['docker-entrypoint.sh'])));
    const mounts = row.Mounts.map(({Type, Name, Source, Destination, RW, Mode, Propagation}) =>
      ({Type, Name, Source, Destination, RW, Mode, Propagation}));
    const byDestination = (a, b) => a.Destination < b.Destination ? -1 : a.Destination > b.Destination ? 1 : 0;
    required(isDeepStrictEqual(mounts.sort(byDestination), [...definition.prior.mounts].sort(byDestination)));
    if (old.service === 'backend') {
      await context.assertOwnership();
      required(!comparisons.has(old.service));
      comparisons.set(old.service, await prepareStoppedWorker(context, plan, row, previousWorker, apiPins.get('backend:true'), retain));
      await context.assertOwnership();
    } else if (old.service !== 'backend') {
      const {withRetainedApiStaging} = await import('./erp-retained-api-staging.mjs');
      const assertOwnership = async () => {
        required(installationGate.getStore() === gate && gate.live && gate.ready && !gate.started);
        await context.assertOwnership();
        return true;
      };
      await assertOwnership();
      const images = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
        'image','inspect',old.image]));
      required(images.length === 1 && images[0].Id === old.image && privateApis.has(old.service));
      let hash;
      const input = {...privateApis.get(old.service), plan, row, previousWorker, stoppedWorker,
        immutableImageInspect:images[0], assertOwnership};
      const {withRetainedApiRollback} = await import('./erp-retained-api-rollback.mjs');
      await withRetainedApiRollback(input, bytes => {
        required(apiPins.get(old.service + ':false') === apiRenderPin(bytes, old.service));
        verifyRollbackInput(bytes, old.service, old.image, config.Env, row.Mounts);
      });
      await withRetainedApiStaging(input, bytes => {
          required(apiPins.get(old.service + ':true') === apiRenderPin(bytes, old.service));
          hash = verifyStagingInput(bytes, old.service, old.image,
            [...config.Env, 'BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget]);
          retain(old.service, row, bytes, hash);
        });
      const api = plan.apiPlans.find(item => item.service === old.service);
      const labels = stagingLabels(old.service, old.image, hash, row);
      comparisons.set(old.service, {id:old.id, labels,
        compare:created => verifyRetainedApiCreated({api, previous:row, created})});
    }
  }
  required(!remaining.size && isDeepStrictEqual(readerRows(), rows));
  await context.assertOwnership();
}

// Private to the authenticated installation owner. No dynamic endpoint,
// arbitrary Engine method, environment forwarding or create retry.
function submitInstallationReader(version, service, bytes) {
  const gate = installationGate.getStore();
  required(gate?.ready && gate.live && gate.started && gate.stagingRoot && !gate.inspectingCreated);
  return submitStoppedReader(version, service, bytes);
}

function submitStoppedReader(version, service, bytes) {
  required(/^(backend|backend-api-[a-f0-9]{48})$/.test(service) && /^1\.[1-9][0-9]{0,2}$/.test(version) &&
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 16 * 1024 ** 2);
  const url = 'http://localhost/v' + version + '/containers/create?name=sabalanerp-' + service + '-1';
  const child = spawnSync('/usr/bin/curl', [
    '--disable','--silent','--noproxy','*','--proto','=http','--unix-socket','/var/run/docker.sock',
    '--http1.1','--connect-timeout','3','--max-time','10','--max-filesize','4096','--request','POST',
    '--header','Content-Type: application/json','--header','Expect:','--data-binary','@-',
    '--write-out','%{http_code}','--',url],
  {cwd:'/', env:{PATH:'/usr/bin:/bin', LC_ALL:'C'}, input:bytes, stdio:['pipe','pipe','ignore'],
    timeout:12000, killSignal:'SIGKILL', maxBuffer:4099});
  const raw = child.stdout;
  try {
    required(!child.error && child.status === 0 && child.signal === null && Buffer.isBuffer(raw) &&
      raw.length > 3 && raw.length <= 4099 && raw.toString('latin1',raw.length-3) === '201');
    return {service, status:201, body:Buffer.from(raw.subarray(0,-3))};
  } finally { raw?.fill(0); }
}

// Private to a separately admitted release owner. The render command never
// enters this path. Finish the entire archive read and its final checks before
// removing anything. No launch, retry, volume removal or name-based deletion.
async function stageReleaseWorker(context, enrollment, readEnrollment, expectedHash, assertReplacement, acknowledge, assertArchive) {
  const {readReleaseWorkerHistory} = await import('./erp-release-worker-history.mjs');
  const {withReleaseWorkerRecord, readReleaseWorkerRecord} = await import('./erp-release-worker-record.mjs');
  const {returnedId} = await import('./erp-installation-prefix.mjs');
  const {enrolledId} = enrollment;
  const pid = process.pid;
  let bytes, prepared, response, createdId;
  required(digest(expectedHash) && context.session.phase === 'RELEASE_STARTED' &&
    typeof assertReplacement === 'function' && await assertReplacement() === true);
  try {
    await withReleaseStaging(context, enrollment, readEnrollment, async (body, identity, cut) => {
      required(!bytes && identity.configHash === expectedHash && identity.service === 'backend');
      bytes = Buffer.from(body);
      prepared = cut;
    });
    const {options, compare, before, copies} = prepared;
    const pin = sha(bytes);
    const docker = args => execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args]);
    const endpoint = () => {
      const st = fs.lstatSync('/var/run/docker.sock',{bigint:true});
      required(st.isSocket() && st.uid === 0n && !(st.mode & 2n));
      return [st.dev,st.ino,docker(['version','--format','{{.Server.APIVersion}}'])];
    };
    const socket = endpoint();
    const project = () => docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp'])
      .split(/\s+/).sort();
    const original = project();
    required(original.length === 7 && original.includes(enrolledId) &&
      original.every(digest) && new Set(original).size === original.length);
    const others = original.filter(id => id !== enrolledId);
    async function check(ids) {
      required(pid === process.pid && await assertReplacement() === true &&
        await options.context.assertOwnership() === true && sha(bytes) === pin &&
        isDeepStrictEqual(endpoint(), socket) && isDeepStrictEqual(project(), ids));
      copies();
    }
    async function confirm(step, createdId = null) {
      const saved = await readReleaseWorkerHistory(options);
      required(saved.step === step && saved.createdId === createdId &&
        saved.heartbeat === context.rows.at(-1).hash);
      await assertArchive();
    }
    await withReleaseWorkerRecord(options, async record => {
      await check(original);
      before();
      await record.intent();
      await confirm('intent');
      acknowledge('intent', enrolledId);
      await check(original);
      before();
      const removedId = docker(['container','rm',enrolledId]);
      required(removedId === enrolledId);
      await record.removed();
      await confirm('removed');
      acknowledge('removed', enrolledId);
      await check(others);
      const vacant = readerCensus();
      compare(bytes, {removedId, vacant, current:null, response:null});
      await check(others);
      required(isDeepStrictEqual(readerCensus(), vacant));
      response = submitStoppedReader(socket[2], 'backend', bytes);
      createdId = returnedId(response, 'backend');
      required(!original.includes(createdId));
      await record.created(createdId);
      const expected = [...others,createdId].sort();
      await check(expected);
      const current = readerCensus();
      required(compare(bytes, {removedId, vacant, current, response}) === createdId);
      await confirm('created', createdId);
      acknowledge('created', createdId);
      await check(expected);
      required(isDeepStrictEqual(readerCensus(), current));
    });
    const saved = await readReleaseWorkerRecord(options);
    required(saved.step === 'created' && saved.createdId === createdId);
    await check([...others,createdId].sort());
    return createdId;
  } finally {
    response?.body.fill(0);
    bytes?.fill(0);
  }
}

async function createInstallationReaders(context, plan, comparisons, inputs, apiPins) {
  const gate = installationGate.getStore();
  required(gate?.live && gate.ready && gate.started && !gate.inspectingCreated &&
    gate.assertOwnership === context.assertOwnership && context.request.command === 'installation-stage' &&
    context.request.phase === 'MUTATION_STARTED' && comparisons.size === plan.predecessors.length &&
    plan.enrolledWorker.image === plan.previousBackend &&
    plan.readers.every(reader => reader.service !== 'backend' || reader.image === plan.enrolledWorker.image) &&
    plan.definitions.some(item => item.service === 'backend' && item.staged.image === plan.previousBackend));
  await context.assertOwnership();
  const targets = new Set(['/sabalanerp-backend-1', ...plan.apiPlans.map(api => api.name)]);
  const rows = readerRows();
  required(targets.size === rows.length && rows.length === plan.predecessors.length &&
    rows.every(row => plan.predecessors.some(old => old.id === row.Id && old.image === row.Image)));
  // The renderers clear their own buffers on return. These private copies
  // belong only to this cut. Verify the exact bytes and the canonical member
  // projection separately, including the staged Compose configuration hash.
  required(inputs.size === rows.length && gate.workerReference === context.approval.binding.workerReference);
  for (const old of plan.predecessors) {
    const input = inputs.get(old.service);
    const comparison = comparisons.get(old.service);
    const current = rows.find(row => row.Id === old.id);
    required(input && comparison && current && comparison.id === old.id &&
      isDeepStrictEqual(current, input.previous) && current.Image === old.image &&
      current.Config.Labels['com.docker.compose.service'] === old.service &&
      comparison.labels['com.docker.compose.image'] === old.image &&
      comparison.labels['com.docker.compose.config-hash'] === input.configHash &&
      sha(input.bytes) === input.rawSha256 &&
      apiRenderPin(input.bytes, old.service) === apiPins.get(old.service + ':true'));
  }
  await context.assertOwnership();
  required(installationGate.getStore() === gate && gate.live && gate.ready && gate.started &&
    !gate.inspectingCreated && isDeepStrictEqual(readerRows(), rows));
  // No entry unless the original independent recovery handoff and actual
  // stopped fleet have been accepted by this installation owner.
  required(context.session.targetCommit === '2d7e828aa4f31ae3e5ea460fe4f249852c259dbc' &&
    rows.length === 2 && rows.every(row => targets.has(row.Name)) &&
    digest(context.approval.recoveryReadySha256) && digest(context.approval.independentReadback) &&
    digest(context.approval.binding.closureSha256) && digest(context.approval.operationId) &&
    context.approval.binding.closureSha256 === readerClosure(context.rows, context.session));
  const {installationPrefix} = await import('./erp-installation-prefix.mjs');
  const {withInstallationEngineRequests} = await import('./erp-installation-engine.mjs');
  const registry = bundle('biometricWorkstationRegistry');
  const base = registry.parseRegistryBase(context.settings.composeBase());
  const docker = args => execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args]);
  const socket = '/var/run/docker.sock';
  const inspectSocket = () => {
    const st = fs.lstatSync(socket, {bigint:true});
    required(st.isSocket() && st.uid === 0n && !(st.mode & 2n));
    return [st.dev,st.ino];
  };
  const endpoint = inspectSocket();
  const version = docker(['version','--format','{{.Server.APIVersion}}']);
  required(/^1\.[1-9][0-9]{0,2}$/.test(version));
  const order = [plan.apiPlans[0].service, 'backend'];
  const responses = [];
  const original = new Set(rows.map(row => row.Id));
  const ownerPid = process.pid;
  const leaseExpiry = Date.parse(context.rows.at(-1).details.leaseExpiresAt);
  const project = () => docker(['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp'])
    .split(/\s+/).sort();
  const fleet = project();
  required(fleet.length === 7 && fleet.every(digest) && new Set(fleet).size === fleet.length &&
    rows.every(row => fleet.includes(row.Id)));
  const others = fleet.filter(id => !original.has(id));
  function resources() {
    const observations = new Map();
    const compose = docker(['compose','version','--short']).replace(/^v/, '');
    for (const old of plan.predecessors) {
      const row = inputs.get(old.service).previous;
      required(row.Config.Labels['com.docker.compose.version'] === compose);
      const names = row.Mounts.filter(m => m.Type === 'volume').map(m => m.Name).sort();
      required(names.length && new Set(names).size === names.length &&
        names.every(name => /^sabalanerp_[a-z_]+$/.test(name)));
      const volumes = JSON.parse(docker(['volume','inspect',...names])).map(
        ({Name,Driver,Scope,Mountpoint,Options}) => ({Name,Driver,Scope,Mountpoint,Options}));
      const images = JSON.parse(docker(['image','inspect',old.image]));
      required(images.length === 1 && images[0].Id === old.image);
      observations.set(old.service,{image:images[0],volumes});
    }
    return observations;
  }
  const observations = resources();
  const attempts = new Map();
  const root = path.dirname(registrySource);
  const parent = fs.lstatSync(root);
  required(parent.isDirectory() && parent.uid === 0 && !(parent.mode & 0o022) && fs.realpathSync(root) === root);
  const directory = () => {
    const st = fs.lstatSync(registrySource,{bigint:true});
    required(st.isDirectory() && st.uid === 0n && (st.mode & 0o7777n) === 0o700n &&
      fs.realpathSync(registrySource) === registrySource && fs.readdirSync(registrySource).length === 0);
    return [st.dev,st.ino];
  };
  let createdRoot;
  async function checkPrefix(prefix) {
    required(process.pid === ownerPid && installationGate.getStore() === gate &&
      gate.ready && gate.live && gate.started && !gate.inspectingCreated &&
      await context.assertOwnership() === true && isDeepStrictEqual(endpoint,inspectSocket()) &&
      version === docker(['version','--format','{{.Server.APIVersion}}']) &&
      isDeepStrictEqual(resources(),observations));
    if (createdRoot) required(isDeepStrictEqual(directory(),createdRoot));
    const census = readerCensus();
    required(isDeepStrictEqual(project(), [...others,...census.map(r => r.Id)].sort()));
    const observed = installationPrefix({plan, comparisons, inputs, census, responses, registry, base});
    required(observed.prefix === prefix && observed.vacant === (prefix % 2 ? order[responses.length] : null));
    for (const [file, raw] of attempts) required(readPinnedContent(file,sha(raw),
      {privatePlan:true,maximum:4096}).equals(raw));
    required(await context.assertOwnership() === true && isDeepStrictEqual(inspectSocket(),endpoint) &&
      Math.min(leaseExpiry,context.approval.expiresAt) > Date.now() + 45000);
  }
  const syncDir = dir => {
    const fd = fs.openSync(dir, fs.constants.O_DIRECTORY | fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  };
  const record = (step, service, id) => {
    required(/^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(context.session.deploymentId) && digest(id));
    const file = path.join(context.reports,'reader-stage-' + context.session.deploymentId + '-' + step + '.json');
    const raw = Buffer.from(JSON.stringify({deploymentId:context.session.deploymentId,
      inventory:context.approval.inventorySha256, workerReference:gate.workerReference,
      decision:context.approval.operationId, step, service, id}) + '\n');
    const fd = fs.openSync(file,'wx',0o400);
    try { fs.writeFileSync(fd,raw); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDir(context.reports);
    attempts.set(file,raw);
  };
  const requests = new Map();
  try {
    await checkPrefix(0);
    withInstallationEngineRequests({plan, comparisons, inputs, apiPins, observations}, buffers => {
      for (const [service, bytes] of buffers) requests.set(service,Buffer.from(bytes));
    });
    required(requests.size === 2 && order.every(service => requests.has(service)));
    await checkPrefix(0);
    for (const step of [0,1,2,3,'created-0','created-1']) {
      const file = path.join(context.reports,'reader-stage-' + context.session.deploymentId + '-' + step + '.json');
      required(!fs.lstatSync(file,{throwIfNoEntry:false}));
    }
    record(0, order[0], inputs.get(order[0]).previous.Id);
    await checkPrefix(0);
    fs.mkdirSync(registrySource,{mode:0o700});
    createdRoot = directory();
    syncDir(root);
    gate.stagingRoot = createdRoot;
    for (const [index,service] of order.entries()) {
      const previous = inputs.get(service).previous;
      const prefix = 2 * index;
      if (index) record(prefix,service,previous.Id);
      await checkPrefix(prefix);
      // Exact full ID only. No force, volume deletion, name lookup or retry.
      required(docker(['container','rm',previous.Id]) === previous.Id);
      record(prefix + 1,service,previous.Id);
      await checkPrefix(prefix + 1);
      const response = submitInstallationReader(version,service,requests.get(service));
      responses.push(response);
      const observed = installationPrefix({plan, comparisons, inputs, census:readerCensus(), responses, registry, base});
      required(observed.prefix === prefix + 2 && observed.vacant === null);
      record('created-' + index,service,JSON.parse(response.body).Id);
      await checkPrefix(prefix + 2);
    }
    await checkPrefix(4);
  } finally {
    for (const bytes of requests.values()) bytes.fill(0);
    for (const response of responses) response.body.fill(0);
  }
}

async function stageInstallationFleet(context, verifyWorker) {
  await context.assertOwnership();
  const privateApis = new Map();
  const before = await prepareInstallationReaders(context, privateApis);
  await context.assertOwnership();
  required(isDeepStrictEqual(await prepareInstallationReaders(context), before));
  await context.assertOwnership();
  const gate = installationGate.getStore();
  required(gate?.live && gate.ready && !gate.started && gate.assertOwnership === context.assertOwnership);
  const comparisons = new Map();
  const inventory = recordedReaders(context.rows, context.request, context.session, context.approval);
  const observeEdge = async () => {
    if (before.candidateBackend === before.previousBackend) return;
    const {_observeSmsStageStops} = await import('./erp-edge-fallback.mjs');
    await context.assertOwnership();
    const cut = await _observeSmsStageStops({session:context.session, inventory});
    required(cut.publicationSha256 === before.publicationSha256 && cut.rollbackBuildId === before.rollbackBuildId &&
      before.apiPlans.length === 1 && before.apiPlans[0].buildId === cut.activeBuildId &&
      before.readers.some(item => item.service === 'backend' && item.buildId === cut.rollbackBuildId &&
        item.image === before.previousBackend) && Date.parse(cut.supportUntil) <= Date.now() &&
      digest(cut.archiveSha256) && cut.unknownCount === 5);
    await context.assertOwnership();
    return cut;
  };
  const edge = await observeEdge();
  const inputs = new Map(), apiPins = new Map();
  const retain = (service, previous, bytes, configHash) => {
    required(installationGate.getStore() === gate && gate.live && gate.ready && !gate.started &&
      !gate.inspectingCreated && !inputs.has(service) && digest(configHash) && Buffer.isBuffer(bytes) &&
      before.predecessors.some(old => old.service === service && old.id === previous.Id && old.image === previous.Image));
    const rawSha256 = sha(bytes);
    inputs.set(service, {previous, configHash, rawSha256, bytes:Buffer.from(bytes)});
  };
  try {
    try {
      const previousWorker = await verifyWorker(before, comparisons, apiPins);
      required(apiPins.size === 2 * before.apiPlans.length + 1);
      await context.assertOwnership();
      await compareStoppedReaders(context, before, privateApis, comparisons, previousWorker, apiPins, retain);
      required(isDeepStrictEqual(await observeEdge(), edge));
    } finally { privateApis.clear(); }
    await context.assertOwnership();
    required(gate.live && gate.ready && !gate.started && digest(gate.workerReference));
    // A verified archive is not a serving reader. Preserve every published
    // binding and the rollback carrier before entering the replacement phase.
    required(before.definitions.some(item => item.staged.image === before.previousBackend) &&
      before.readers.every(reader => before.definitions.some(item =>
        reader.service === item.service && reader.image === item.staged.image)),
      'BIOMETRIC_STAGED_READER_COVERAGE_UNPROVEN');
    gate.started = true;
    await createInstallationReaders(context, before, comparisons, inputs, apiPins);
  } finally {
    for (const input of inputs.values()) input.bytes.fill(0);
    inputs.clear();
    apiPins.clear();
  }
  gate.inspectingCreated = true;
  await context.assertOwnership();
  const inspectFleet = async () => {
    const current = inspectCreatedReaders(context, before, comparisons);
    if (edge) {
      await context.assertOwnership();
      const {_observeSmsStageCreated} = await import('./erp-edge-fallback.mjs');
      const observed = await _observeSmsStageCreated({session:context.session,
        inventory, rows:current.rows, stage:edge});
      required(observed.stagedFleetSha256 === current.stagedFleetSha256 &&
        observed.archiveSha256 === edge.archiveSha256 && observed.unknownCount === edge.unknownCount);
      await context.assertOwnership();
    }
    return current;
  };
  const inspected = await inspectFleet();
  const {stagedFleetSha256} = inspected;
  await context.review.request('installation-staged', {stagedFleetSha256});
  await requestIndependentReview(context.review, 'installation-stage', 'installation-staged');
  const proof = await context.review.read('installation-staged');
  authenticatedHandoff(proof, context.request, context.approval.rollbackReleaseSetSha256);
  required(proof.stagedFleetSha256 === stagedFleetSha256 && proof.recoveryHandoff === context.approval.recoveryHandoff &&
    proof.inventorySha256 === context.approval.inventorySha256 &&
    proof.binding.workerReference === gate.workerReference &&
    proof.closureSha256 === readerClosure(context.rows, context.session) &&
    proof.recoveryReadySha256 === context.approval.recoveryReadySha256 &&
    proof.expiresAt <= context.approval.expiresAt &&
    ['legacyCheckpoint','rollbackInventory','independentReadback'].every(key => proof[key] === context.approval[key]));
  const {installationRequestSha256, installation, heartbeat} = proof.binding;
  required([installationRequestSha256, installation, heartbeat, proof.recoveryReadySha256].every(digest));
  const visibleProof = Object.freeze({
    binding: Object.freeze({installationRequestSha256, installation, heartbeat}),
    ...Object.fromEntries(['stagedFleetSha256','independentAdmission','rollbackReleaseSetSha256',
      'recoveryHandoff','recoveryReadySha256','closureSha256','legacyCheckpoint','rollbackInventory',
      'independentReadback','expiresAt'].map(key => [key, proof[key]])),
  });
  const assertCurrent = () => required(installationGate.getStore() === gate && gate.live &&
    gate.inspectingCreated && proof.expiresAt > Date.now() + 30000);
  const recheck = async () => {
    assertCurrent();
    await context.assertOwnership();
    required(isDeepStrictEqual(await prepareInstallationReaders(context), before));
    const current = await inspectFleet();
    required(current.stagedFleetSha256 === stagedFleetSha256 && current.registry === inspected.registry &&
      isDeepStrictEqual(current.base, inspected.base) && isDeepStrictEqual(current.rows, inspected.rows) &&
      isDeepStrictEqual(await context.review.read('installation-staged'), proof));
    await context.assertOwnership();
    assertCurrent();
  };
  await recheck();
  return Object.freeze({recheck, async inspect(callback) {
    await recheck();
    try {
      await withStagedReaderViews(inspected, assertCurrent, scoped => callback(Object.freeze({proof: visibleProof, ...scoped})));
    } finally {
      await recheck();
    }
  }});
}

// Only the controller creates the durable intent. Pin the exact bytes and
// inode once visible. Its presence can never admit another execution.
function drainIntentGuard({file, request, rows, approval, binding, remote, trust}) {
  const {deploymentId, releaseId, targetCommit} = request;
  const entry = rows.find(row => row.event === inventoryEvent);
  const {inventory, inventorySha256, rollbackInventory} = entry.details;
  const order = inventory.carriers.filter(item => item.service !== 'backend').map(item => item.id);
  order.push(inventory.carriers.find(item => item.service === 'backend').id);
  const interrupted = ['installation-drain-recovery-check','installation-drain-recover'].includes(request.command);
  const historical = request.command === 'installation-drained' || interrupted;
  const expectedBytes = prior => Buffer.from(JSON.stringify({format: 'sabalan-biometric-reader-drain/v1',
    deploymentId, releaseId, targetCommit, heartbeat: prior.heartbeat, inventorySha256, rollbackInventory,
    recoveryHandoff: prior.recoveryHandoff, recoveryReadySha256: prior.recoveryReadySha256,
    executorSha256: prior.executorSha256,
    admission: prior.independentReadback, order}) + '\n');
  if (!historical) required(request.command === 'installation-drain' &&
    sha(expectedBytes(approval)) === approval.drainIntentSha256);
  let identity;
  return mustExist => {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false, bigint: true});
    if (!stat) {
      required(!historical && !mustExist && !identity);
      return;
    }
    const observed = privateDocument(file, 0o400, 65536);
    const beat = rows.find(row => row.hash === observed.heartbeat);
    required(beat?.event === 'lease-heartbeat' && beat.phase === 'TRAFFIC_BLOCKED' && beat.sequence > entry.sequence &&
      (historical ? beat.sequence < rows.at(-1).sequence : beat.hash === request.heartbeat));
    const original = {...request, command: 'installation-drain', heartbeat: beat.hash};
    const prior = historical ? drainHistory(remote, trust, {...binding, command: original.command, heartbeat: beat.hash,
      installationRequestSha256: sha(JSON.stringify(Object.keys(original).sort().map(key => [key, original[key]]))),
      reviewExpiresAt: Date.parse(beat.details.leaseExpiresAt)}, approval, observed) : approval;
    const bytes = expectedBytes(prior);
    const written = Number(stat.ctimeNs / 1000000n);
    required(prior.validFrom >= Date.parse(beat.at) && written >= prior.readBackAt && written < prior.expiresAt - 30000 &&
      (!historical || written <= Date.parse(rows.at(-1).at)) && sha(bytes) === approval.drainIntentSha256 &&
      readPinnedContent(file, approval.drainIntentSha256, {privatePlan: true, maximum: 65536}).equals(bytes));
    const current = fs.lstatSync(file, {bigint: true});
    identity ??= [stat.dev, stat.ino, stat.ctimeNs];
    required(isDeepStrictEqual(identity, [current.dev, current.ino, current.ctimeNs]));
    if (interrupted) {
      const {stopped, finished, terminalClaims} = approval;
      required(Array.isArray(stopped) && stopped.length > 0 && isDeepStrictEqual(stopped, order.slice(0, stopped.length)) &&
        Array.isArray(terminalClaims) && terminalClaims.length === stopped.length &&
        Array.isArray(finished) && finished.length === stopped.length &&
        finished.every((at, i) => Number.isSafeInteger(at) && at > (i ? finished[i - 1] : written) &&
          at <= Date.parse(rows.at(-1).at)));
    }
    if (historical) return {drainIntentSha256: prior.drainIntentSha256, admission: prior.independentReadback};
  };
}

// Consume only signed observations. The controller owns the intent file and
// the census. Neither the order nor a step selector is supplied by its caller.
function readerRecoverySteps({reports, remote, trust, request, binding, approval, entry, admission, guard, erpWorkerSha256, verifyApiReturn}) {
  const {deploymentId, releaseId, targetCommit, heartbeat, maintenanceSha256} = request;
  const {inventory, inventorySha256, rollbackInventory} = entry;
  const {stopped, terminalClaims, finished, drainIntentSha256, recoveryReadySha256,
    recoveryHandoff, independentReadback} = approval;
  const workers = inventory.carriers.filter(c => c.service === 'backend');
  const [worker] = workers;
  const expected = new Map(inventory.carriers.map(c => [c.id, c]));
  required(workers.length === 1 && worker.activeClaimSha256 === inventory.priorWorker &&
    expected.size === inventory.carriers.length && stopped.length > 0 &&
    new Set(stopped).size === stopped.length && stopped.every(id => expected.has(id)));
  const recoveringWorker = stopped.includes(worker.id);
  const apis = stopped.filter(id => id !== worker.id);
  const order = recoveringWorker ? [worker.id, ...apis] : apis;
  if (recoveringWorker && inventory.carriers.length !== 1) {
    required(inventory.carriers.length === 2 && apis.length === 1 &&
      expected.get(apis[0]).service.startsWith('backend-api-') && isDeepStrictEqual(stopped,[apis[0],worker.id]) &&
      digest(approval.executorSha256) && approval.recoveryExecutorSha256 === approval.executorSha256 &&
      approval.rebindWriterSha256 === approval.executorSha256 && approval.executorSha256 === approval.manifest.earlyRecovery,
      'BIOMETRIC_READER_REBIND_UNAVAILABLE');
  }
  const claimFile = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-runtime-native.json';
  let retiredNamespace, terminalPin, rebindNamespace;
  if (recoveringWorker) {
    // Match backend-runtime-owner.encode and the controller's nativeClaimBytes.
    // The terminal journal digest instead covers parsed JSON without LF.
    const encode = claim => {
      const json = JSON.stringify(claim, (_, value) => {
        if (typeof value === 'number') required(Number.isSafeInteger(value));
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
      });
      return Buffer.from(json.replace(/[\u007f-\uffff]/g,
        unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
    };
    const raw = readPinnedContent(claimFile, undefined, {maximum: 16384});
    const claim = JSON.parse(raw);
    required((fs.lstatSync(claimFile).mode & 0o7777) === 0o600 && raw.equals(encode(claim)) &&
      sha(JSON.stringify(claim)) === terminalClaims[stopped.indexOf(worker.id)] &&
      claim.format === 'sabalan-runtime-native/v1' && claim.role === 'standalone' && claim.phase === 'QUIESCENT' &&
      claim.nativeReaped === true && claim.databaseQuiet === true && claim.nativeStatus === 0 &&
      typeof claim.stoppedBySignal === 'boolean' && claim.activeClaimSha256 === inventory.priorWorker &&
      typeof claim.instanceId === 'string' && /^[a-f0-9]{48}$/.test(claim.instanceId) &&
      claim.namespace === 'sabalan-rt-' + claim.instanceId && claim.clusterIdentifier === binding.systemIdentifier &&
      claim.initialDatabase.name === 'sabalanerp' && claim.initialDatabase.oid === binding.databaseOid &&
      isDeepStrictEqual(claim.connection, {host: '/run/sabalan-postgres', port: 5432, user: 'sabalan_application_runtime'}) &&
      claim.commandSha256 === sha('["sh","scripts/start-backend.sh"]\n'));
    const predecessor = {...claim, phase: 'ACTIVE'};
    for (const key of ['nativeReaped','databaseQuiet','nativeStatus','stoppedBySignal','activeClaimSha256'])
      delete predecessor[key];
    required(sha(encode(predecessor)) === inventory.priorWorker);
    retiredNamespace = claim.namespace;
    terminalPin = sha(raw);
  }
  const bytes = Buffer.from(JSON.stringify({format: 'sabalan-biometric-reader-recovery-intent/v1',
    deploymentId, releaseId, targetCommit, heartbeat, maintenanceSha256, inventorySha256, rollbackInventory,
    drainIntentSha256, recoveryReadySha256, recoveryHandoff, independentReadback, order}) + '\n');
  const recoveryIntentSha256 = sha(bytes);
  const file = path.join(reports, 'biometric-reader-recovery-' + deploymentId + '.json');
  const seen = new Set([independentReadback, admission, entry.independentReadback]);
  const operations = new Set([approval.operationId, approval.drainOperationId]);
  const identities = new Set(inventory.carriers.flatMap(c => [c.activeClaimSha256, c.instanceSha256, c.lifetimeSha256]));
  const grants = new Map();
  const pending = new Set(stopped);
  const restored = new Set();
  const apiTerminals = new Map();
  let index = -1, stage = 'intent', previousReadback = independentReadback, workerSha256 = inventory.priorWorker;
  // Keep the entire signed cut, including siblings which never stopped.
  // Only an authenticated after decision can advance one runtime identity.
  const verifyReaders = () => {
    const rows = readerRows();
    const unseen = new Set(expected.keys());
    const namespaces = new Set();
    required(rows.length === expected.size &&
      isDeepStrictEqual([...pending], stopped.filter(id => !restored.has(id))) &&
      isDeepStrictEqual([...restored], order.slice(0, restored.size)));
    for (const row of rows) {
      const current = expected.get(row.Id);
      const {State: state, HostConfig: host, Config: config} = row;
      required(current && unseen.delete(row.Id) && row.Image === current.image &&
        config.Labels['com.docker.compose.service'] === current.service &&
        row.Name === '/sabalanerp-' + current.service + '-1' &&
        host.AutoRemove === false && host.Privileged === false && state.Dead === false && state.Paused === false &&
        state.Restarting === false && state.OOMKilled === false && state.Error === '' &&
        sha(JSON.stringify([state.StartedAt, row.RestartCount])) === current.lifetimeSha256);
      preservedReaderMounts(row, current, false);
      const standalone = row.Id === worker.id;
      const reader = inventory.readers.find(item => item.service === current.service);
      const file = standalone ? claimFile : path.join(path.dirname(claimFile), 'erp-api',
        sha(reader.buildId), 'deployment-runtime-native.json');
      const exited = pending.has(row.Id);
      const raw = readPinnedContent(file, exited ? undefined : current.activeClaimSha256, {maximum: 16384});
      const claim = JSON.parse(raw);
      required((fs.lstatSync(file).mode & 0o7777) === 0o600 &&
        claim.format === 'sabalan-runtime-native/v1' && claim.role === (standalone ? 'standalone' : 'erp-api') &&
        claim.clusterIdentifier === binding.systemIdentifier && claim.initialDatabase.name === 'sabalanerp' &&
        claim.initialDatabase.oid === binding.databaseOid && typeof claim.instanceId === 'string' &&
        /^[a-f0-9]{48}$/.test(claim.instanceId) && claim.namespace === 'sabalan-rt-' + claim.instanceId &&
        !namespaces.has(claim.namespace));
      namespaces.add(claim.namespace);
      if (!standalone) required(claim.buildId === reader.buildId &&
        claim.workerSha256 === (exited ? inventory.priorWorker : workerSha256));
      if (exited) {
        const position = stopped.indexOf(row.Id);
        required(state.Status === 'exited' && state.Running === false && state.Pid === 0 && state.ExitCode === 0 &&
          Date.parse(state.FinishedAt) === finished[position] && claim.phase === 'QUIESCENT' &&
          claim.activeClaimSha256 === current.activeClaimSha256 && claim.nativeReaped === true &&
          claim.databaseQuiet === true && claim.nativeStatus === 0 &&
          sha(JSON.stringify(claim)) === terminalClaims[position]);
        if (!standalone) apiTerminals.set(row.Id,{claim,previousSha256:sha(raw)});
      } else {
        if (!standalone && !recoveringWorker && restored.has(row.Id)) {
          verifyApiReturn(apiTerminals.get(row.Id).claim,terminalClaims[stopped.indexOf(row.Id)],claim,workerSha256);
        }
        required(state.Status === 'running' && state.Running === true &&
          (closedPredecessor(current) ? (restored.has(row.Id) ?
            recoveredApiClosure(row,deploymentId,{heartbeat,inventorySha256,recoveryIntentSha256,workerSha256,
              previousSha256:apiTerminals.get(row.Id).previousSha256}).claimSha256 === current.activeClaimSha256 :
            blockedApiHealth(row,deploymentId) === current.health) : state.Health?.Status === 'healthy') &&
          state.Pid > 1 && claim.phase === 'ACTIVE' &&
          sha(JSON.stringify([state.Pid, state.StartedAt, row.RestartCount])) === current.instanceSha256);
        if (standalone) required(current.activeClaimSha256 === workerSha256 && erpWorkerSha256(row) === workerSha256);
      }
    }
    required(!unseen.size);
  };
  let until = approval.expiresAt, last = approval.readBackAt, fence, intentReadAt, busy = false, failed = false;
  const verifyFence = () => {
    const stat = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
    if (stage === 'intent') return required(!stat);
    required(stat && readPinnedContent(file, recoveryIntentSha256, {privatePlan: true, maximum: 65536}).equals(bytes));
    const current = fs.lstatSync(file, {bigint: true});
    const identity = st => [st.dev, st.ino, st.ctimeNs];
    fence ??= identity(stat);
    required(isDeepStrictEqual(fence, identity(stat)) && isDeepStrictEqual(fence, identity(current)) &&
      Number(stat.ctimeNs / 1000000n) >= intentReadAt);
  };
  const activeWorkerNamespace = () => {
    const active = JSON.parse(readPinnedContent(claimFile, workerSha256, {maximum: 16384}));
    required(active.format === 'sabalan-runtime-native/v1' && active.role === 'standalone' &&
      active.previousSha256 === terminalPin && digest(terminalPin) &&
      typeof active.instanceId === 'string' && /^[a-f0-9]{48}$/.test(active.instanceId) &&
      active.namespace === 'sabalan-rt-' + active.instanceId && active.namespace !== retiredNamespace &&
      active.phase === 'ACTIVE' && active.clusterIdentifier === binding.systemIdentifier &&
      active.initialDatabase.name === 'sabalanerp' && active.initialDatabase.oid === binding.databaseOid);
    return active.namespace;
  };
  const check = async () => {
    await guard();
    required(!failed && until > Date.now() + 30000);
    verifyFence();
    if (recoveringWorker && (stage === 'intent' || (stage === 'before' && order[index] === worker.id))) {
      readPinnedContent(claimFile, terminalPin, {maximum: 16384});
      required((fs.lstatSync(claimFile).mode & 0o7777) === 0o600);
    }
    if (workerSha256 !== inventory.priorWorker) {
      const current = activeWorkerNamespace();
      required(rebindNamespace === undefined || current === rebindNamespace);
    }
    // The controller owns publication. Re-read its actual pinned bytes on
    // entry to after and through every subsequent decision, including finish.
    for (const {file, pin} of grants.values()) {
      required((fs.lstatSync(file).mode & 0o7777) === 0o600);
      readPinnedContent(file, pin, {maximum: 16384});
    }
  };
  return Object.freeze({
    retiredNamespace,
    // During grant publication the API can transition from stopped to
    // running. Recheck the Worker itself without assuming an API state.
    get rebindNamespace() {
      if (rebindNamespace === undefined) return undefined;
      const [row, ...extra] = readerRows().filter(item => item.Id === worker.id);
      const current = expected.get(worker.id);
      required(!failed && !pending.has(worker.id) && until > Date.now() + 30000 &&
        row && !extra.length && row.Image === current.image && row.State.Status === 'running' &&
        !row.State.Restarting && !row.State.Paused && !row.State.Dead && !row.State.OOMKilled &&
        sha(JSON.stringify([row.State.Pid, row.State.StartedAt, row.RestartCount])) === current.instanceSha256 &&
        current.activeClaimSha256 === workerSha256 && erpWorkerSha256(row) === workerSha256 &&
        activeWorkerNamespace() === rebindNamespace);
      preservedReaderMounts(row, current, false);
      return rebindNamespace;
    },
    async read() {
      if (busy || stage === 'done') failed = true;
      required(!failed);
      busy = true;
      try {
        await check();
        const id = order[index], position = stopped.indexOf(id);
        const api = stage !== 'intent' && id !== worker.id;
        if (stage !== 'intent') required(position >= 0 && pending.has(id));
        if (api) required(recoveringWorker === (workerSha256 !== inventory.priorWorker));
        const rebind = api && recoveringWorker && stage === 'before';
        let grant;
        const challenge = {...binding, gateOperationId: approval.operationId, inventorySha256, rollbackInventory,
          drainIntentSha256, recoveryReadySha256, recoveryHandoff, recoveryIntentSha256, stage, index, previousReadback,
          exited: stage === 'intent' ? null : {id, status: 'exited',
            terminal: terminalClaims[position], finished: finished[position]},
          ...(rebind ? {rebindWorkerSha256: workerSha256} : {})};
        const review = await requestRecoveryObservation({remote, trust, challenge, guard: check, step: true});
        const p = await review.read('reader-recovery-step');
        const {carrier, observedAt, readBackAt, expiresAt} = p;
        required(p.independentAdmission === request.approvalSha256 && p.recoveryHandoff === recoveryHandoff &&
          ['heartbeat','recoveryIntentSha256','stage','index','previousReadback'].every(key =>
            !Object.hasOwn(p, key) || p[key] === challenge[key]) &&
          !operations.has(p.operationId) && p.unknownCount === 0 && digest(p.sourceSha256) &&
          digest(p.independentReadback) && p.sourceSha256 !== p.independentReadback && !seen.has(p.independentReadback) &&
          Number.isSafeInteger(observedAt) && Number.isSafeInteger(readBackAt) &&
          p.validFrom >= last && observedAt >= p.validFrom && observedAt > last &&
          (!fence || observedAt >= Number(fence[2] / 1000000n)) && observedAt < readBackAt &&
          readBackAt <= Date.now() && expiresAt <= until);
        if (stage === 'intent') required(carrier === null);
        else if (stage === 'before') {
          required(isDeepStrictEqual(carrier, challenge.exited));
          if (rebind) {
            const {service, image} = inventory.carriers.find(c => c.id === id);
            const reader = inventory.readers.find(row => row.service === service);
            required(reader && service === 'backend-api-' + sha(reader.buildId).slice(0, 48) && image === reader.image);
            // Match watchApiRebind's exact sorted bytes. The controller must
            // independently pin the actual file through all later reviews.
            const pin = sha(JSON.stringify({container: id, format: 'sabalan-api-rebind/v1',
              image, service, workerSha256}) + '\n');
            const file = path.join('/var/lib/sabalan-blue-green/api-grants', sha(reader.buildId), workerSha256 + '.json');
            required(!grants.has(id) && p.rebindGrantSha256 === pin && !fs.lstatSync(file, {throwIfNoEntry: false}));
            grant = {file, pin};
          }
        } else {
          if (api && recoveringWorker) required(grants.has(id));
          const prior = inventory.carriers.find(c => c.id === id);
          const {activeClaimSha256, instanceSha256, lifetimeSha256} = carrier;
          const fresh = [activeClaimSha256, instanceSha256, lifetimeSha256];
          required(fresh.every(value => digest(value) && !identities.has(value)) &&
            isDeepStrictEqual(carrier, {...prior, activeClaimSha256, instanceSha256, lifetimeSha256}));
          for (const value of fresh) identities.add(value);
          if (id === worker.id) workerSha256 = activeClaimSha256;
        }
        if (stage === 'after') {
          required(pending.delete(id) && id === order[restored.size]);
          restored.add(id);
          expected.set(id, carrier);
        }
        const remaining = [...pending];
        required(p.workerSha256 === workerSha256 && isDeepStrictEqual(p.remaining, remaining));
        // Pin the ACTIVE claim on both sides of this final lease observation.
        // Worker startup and ordinary API recovery may legitimately have no pool.
        verifyReaders();
        if (grant) rebindNamespace = activeWorkerNamespace();
        await check();
        // Keep the new pool live across the controller's exclusive grant
        // publication, restart, and authenticated after observation.
        if (stage === 'after' && api && recoveringWorker) {
          required(rebindNamespace === activeWorkerNamespace());
          rebindNamespace = undefined;
        }
        if (grant) {
          required(!fs.lstatSync(grant.file, {throwIfNoEntry: false}));
          grants.set(id, grant);
        }
        until = expiresAt;
        required(until > Date.now() + 30000);
        const result = structuredClone({recoveryIntentSha256, heartbeat, stage, index, previousReadback,
          independentReadback: p.independentReadback, unknownCount: p.unknownCount, expiresAt,
          workerSha256, remaining, carrier, ...(rebind ? {rebindGrantSha256: p.rebindGrantSha256} : {})});
        operations.add(p.operationId);
        seen.add(p.independentReadback);
        previousReadback = p.independentReadback;
        last = readBackAt;
        if (stage === 'intent') intentReadAt = last;
        if (stage === 'before') stage = 'after';
        else stage = ++index === order.length ? 'done' : 'before';
        return result;
      } catch (error) {
        failed = true;
        throw error;
      } finally { busy = false; }
    },
    async finish() {
      required(!busy && stage === 'done' && index === order.length && pending.size === 0 && restored.size === order.length);
      await check();
      verifyReaders();
      await check();
    },
  });
}

export async function withVerifiedBiometricInstallation(input, work) {
  return withInstallationOwner(input, work, false);
}

export async function withVerifiedInterruptedDrainObservation(input, work) {
  await withInstallationOwner(input, work, true);
}

// Separate from the check owner. No CLI dispatch, issuer or execution grant.
export async function withVerifiedReaderRecoveryObservation(input, work) {
  await withInstallationOwner(input, work, true, true);
}

async function withInstallationOwner(input, work, observationOnly, recoverySteps = false) {
  const gate = {live: true, ready: false, started: false};
  try {
    required(!installationGate.getStore() && typeof work === 'function' &&
      process.platform === 'linux' && process.geteuid() === 0);
    const request = Object.freeze({...input});
    const {command, phase, sessionPath, approvalSha256, maintenanceSha256,
      deploymentId, releaseId, targetCommit, heartbeat, installation} = request;
    const preflight = command === 'installation-preflight';
    const capturing = command === 'installation-inventory';
    const checking = command === 'installation-drain-check';
    const executing = command === 'installation-drain';
    const closing = command === 'installation-drained';
    const recovering = command === 'installation-drain-recover';
    const observingDrain = command === 'installation-drain-recovery-check';
    const interrupted = recovering || observingDrain;
    required(interrupted === observationOnly && recovering === recoverySteps);
    const historical = closing || interrupted;
    const blocked = capturing || checking || executing || historical;
    const preparing = command === 'installation-prepare';
    const staging = command === 'installation-stage';
    const initializing = command === 'installation-initialize';
    const fields = ['repository','sessionPath','phase','command','approvalSha256','maintenanceSha256'];
    if (!preflight) fields.push('deploymentId','releaseId','targetCommit','heartbeat','installation');
    required(isDeepStrictEqual(Object.keys(request).sort(), fields.sort()) && request.repository === repository &&
      (preflight || blocked || preparing || staging || initializing) && digest(approvalSha256) && digest(maintenanceSha256) &&
      phase === (preflight ? 'PREFLIGHT' : blocked ? 'TRAFFIC_BLOCKED' : preparing ? 'REMOTE_CHECKPOINT_VERIFIED' : 'MUTATION_STARTED'));
    const argv = process.argv.slice(2);
    required(argv.length === (preflight ? 10 : 9) && isDeepStrictEqual(argv.slice(0, 3), [command, repository, sessionPath]) &&
      isDeepStrictEqual(argv.slice(6, 9), [phase, approvalSha256, maintenanceSha256]) &&
      (preflight || isDeepStrictEqual(argv.slice(3, 6), [deploymentId, releaseId, targetCommit])));
    const settings = deploymentSettings();
    const {reports, remote, backupHost} = settings;
    required(sessionPath === path.join(reports, 'active-deployment-session.json'));
    const state = configurationState(reports);
    if (preflight) {
      // Reject locally before requesting a timed independent decision.
      // Presence alone cannot admit a release. The handoff rechecks the
      // installed bytes against the independent manifest under live ownership.
      required(!fs.lstatSync(sessionPath, {throwIfNoEntry:false}) && !state.current());
      const files = initialInstallationFiles(request);
      required(Object.values(installationExecutors).every(name => name !== null && files.has(name)),
        'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
    }
    const trust = admissionTrust();
    const recovery = bundle('biometricRegistryRecovery');
    const lock = recovery.biometricHostIdentity();
    const {validateDeploymentHostJournal} = bundle('deploymentHostJournal');
    const journal = path.join(reports, 'active-deployment.jsonl');
    const absent = file => !fs.lstatSync(file, {throwIfNoEntry: false});
    const session = preflight ? null : privateDocument(sessionPath, 0o600, 1024 ** 2);
    const rows = preflight ? [] : await validateDeploymentHostJournal(journal);
    const rollbackReleaseSetSha256 = installationRollbackPin(request, session, rows[0]?.details);
    const cut = rows.filter(row => row.event === 'biometric-installation-prepared');
    const deadline = preflight ? Date.now() + 60000 : Date.parse(rows.at(-1)?.details?.leaseExpiresAt);
    const pin = preflight ? null : databaseIdentity();
    const store = preflight ? null : activeStore(pin, session);
    if (!preflight) {
      const transitions = rows.filter(row => row.event === 'phase-transition');
      const phases = ['TRAFFIC_BLOCKED'];
      if (blocked) required(transitions.filter(row => row.phase === phase).length === 1 &&
        rows.filter(row => row.event === inventoryEvent).length === Number(!capturing) &&
        rows.every(row => ['PREFLIGHT','LEASE_ACQUIRED','MAINTENANCE_REQUESTED',phase].includes(row.phase) &&
          row.event !== drainEvent));
      else phases.push('SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED');
      if (staging || initializing) phases.push('MUTATION_STARTED');
      required(session.bootstrap === false && digest(session.leaseToken) && /^[a-f0-9]{40}$/.test(targetCommit) &&
        ['deploymentId','releaseId','targetCommit','phase'].every(key => session[key] === request[key]) &&
        rows[0].event === 'deployment-prepared' && !Object.hasOwn(rows[0].details, 'protectedConfigurationRequired') &&
        !Object.hasOwn(rows[0].details, 'protectedConfiguration') &&
        isDeepStrictEqual(transitions.slice(-phases.length).map(row => row.phase), phases) &&
        rows.every(row => row.deploymentId === deploymentId && !['ROLLBACK_STARTED','RELEASE_STARTED','TRAFFIC_OPENED'].includes(row.phase) &&
          row.event !== 'protected-configuration-verified' &&
          (!row.event.startsWith('biometric-installation-') || row.event === 'biometric-installation-prepared')) &&
        rows.at(-1).event === 'lease-heartbeat' && rows.at(-1).phase === phase && rows.at(-1).hash === heartbeat &&
        cut.length === Number(staging || initializing) && installation === (cut[0]?.hash ?? null));
      if (staging || initializing) {
        const d = cut[0].details;
        required(cut[0].phase === 'REMOTE_CHECKPOINT_VERIFIED' && cut[0].sequence > transitions.at(-2).sequence &&
          cut[0].sequence < transitions.at(-1).sequence && d.format === 'sabalan-biometric-installation/v1' &&
          d.releaseId === releaseId && d.targetCommit === targetCommit &&
          [d.legacyCheckpoint, d.rollbackInventory, d.independentReadback].every(digest));
      }
    }
    // Keep requests outside biometric-registry. That directory must still
    // be empty when the separately authorized installation starts.
    const inbox = remote;
    const scratch = '/run/sabalan-biometric-recovery';
    await assertProtectedErpRemoteMount(remote, backupHost, false);
    const mount = fs.statSync(remote);
    let appended;
    if (blocked) required(/^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId));
    const intentFile = blocked && path.join(reports, 'biometric-reader-drain-' + deploymentId + '.json');
    let inspectIntent, steps, workerLocator, admitted = false, drainRequested = false;
    const guard = async () => {
      workerLocator?.recheck();
      if (blocked && !historical && !admitted) required(absent(intentFile));
      if (inspectIntent && (historical || admitted)) inspectIntent(historical);
      required(gate.live && recovery.biometricHostIdentity() === lock && deadline > Date.now() + 30000 &&
        isDeepStrictEqual(process.argv.slice(2), argv));
      settings.check();
      trust.current();
      for (const dir of observingDrain ? [inbox] : [inbox, scratch]) {
        const st = fs.lstatSync(dir);
        required(st.isDirectory() && fs.realpathSync(dir) === dir && (st.mode & 0o7777) === 0o700 &&
          (dir === inbox ? st.dev === mount.dev && st.uid === mount.uid : st.uid === 0 && fs.statfsSync(dir).type === 0x01021994));
      }
      if (!gate.started || staging) {
        required(!state.current() && absent(path.join(reports, 'biometric-registry.prepared.json')) &&
          absent(registrySource) === !(initializing || (staging && gate.stagingRoot !== undefined)));
        if (staging && gate.stagingRoot) {
          const st = fs.lstatSync(registrySource,{bigint:true});
          required(st.isDirectory() && st.uid === 0n && (st.mode & 0o7777n) === 0o700n &&
            fs.realpathSync(registrySource) === registrySource && fs.readdirSync(registrySource).length === 0 &&
            isDeepStrictEqual(gate.stagingRoot,[st.dev,st.ino]));
        }
      } else if (gate.result) {
        required(isDeepStrictEqual(state.current(), {generation: 1, recoveryReference: gate.result.recoveryReference}));
        const history = await validateDeploymentHostJournal(path.join(reports, 'biometric-registry', 'biometric-registry.jsonl'));
        const last = history.at(-1);
        required(last?.hash === gate.result.journalAnchor && last.deploymentId === deploymentId &&
          last.event === 'completed' && last.phase === 'BIOMETRIC_REGISTRY' &&
          last.details.releaseId === releaseId && last.details.operationId === gate.result.operationId &&
          last.details.action === 'initialize' && last.details.reference === gate.result.recoveryReference);
      }
      if (preflight) required(absent(sessionPath));
      else {
        const namespace = steps?.rebindNamespace;
        required(isDeepStrictEqual(privateDocument(sessionPath, 0o600, 1024 ** 2), session) &&
          (await store.findActive(steps?.retiredNamespace, namespace)).leaseExpiresAt.getTime() === deadline &&
          steps?.rebindNamespace === namespace);
        const observed = await validateDeploymentHostJournal(journal);
        required(isDeepStrictEqual(observed, appended ? [...rows, appended] : rows));
      }
      return true;
    };
    if (staging) {
      await guard();
      const entries = rows.filter(row => row.event === inventoryEvent);
      required(entries.length === 1 && entries[0].details.inventorySha256 === sha(JSON.stringify(entries[0].details.inventory)));
      const {workerStageLocator} = await import('./erp-worker-recovery-index.mjs');
      workerLocator = workerStageLocator(entries[0].details.inventorySha256);
      await guard();
    }
    const binding = {command, phase, approvalSha256, maintenanceSha256, rollbackReleaseSetSha256,
      ...(staging ? {workerReference: workerLocator.reference} : {}),
      ...(preflight || blocked ? {} : {closureSha256: readerClosure(rows, session)}),
      installationRequestSha256: sha(JSON.stringify(fields.map(key => [key, request[key]]))),
      ...(preflight ? {} : {deploymentId, releaseId, targetCommit, heartbeat, installation,
        databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier}),
      reviewExpiresAt: deadline};
    let review, requestedAt;
    if (recovering) {
      requestedAt = Date.now();
      review = await requestRecoveryObservation({trust, guard, remote: inbox, challenge: binding});
    } else if (observingDrain) {
      // The signed observations predate this invocation, but must both
      // follow the current heartbeat. Never issue or refresh a decision.
      requestedAt = Date.parse(rows.at(-1).at);
      review = interruptedDrainObservation({trust, guard, remote: inbox, challenge: binding});
    } else {
      const {FilesystemRemoteCheckpointStore} = bundle('deploymentCheckpointStorage');
      review = independentRegistryReview({trust, guard, local: scratch, remote: inbox, challenge: binding,
        store: new FilesystemRemoteCheckpointStore(inbox, {maxTransientUploadRetries: 0})});
      requestedAt = Date.now();
      await review.request('installation-gate', {});
      if (preflight || capturing || checking || executing || closing || preparing || staging || initializing) {
        await guard();
        await requestIndependentReview(review, command, 'installation-gate');
        await guard();
      }
    }
    const approval = await review.read('installation-gate');
    const handoff = authenticatedHandoff(approval, request, rollbackReleaseSetSha256);
    if (blocked) {
      const {observedAt, readBackAt, sourceSha256, independentReadback} = approval;
      required([approval.inventorySha256, approval.rollbackInventory, sourceSha256, independentReadback].every(digest) &&
        sourceSha256 !== independentReadback && [observedAt, readBackAt].every(Number.isSafeInteger) &&
        approval.validFrom >= Date.parse(rows.at(-1).at) && observedAt >= Math.max(requestedAt, approval.validFrom) &&
        observedAt < readBackAt && readBackAt <= Date.now() && readBackAt < approval.expiresAt);
      if (!capturing) {
        const prior = recordedReaders(rows, request, session, approval);
        required(approval.heartbeat === heartbeat && approval.independentReadback !==
          rows.find(row => row.event === inventoryEvent).details.independentReadback);
        required(digest(approval.executorSha256) && digest(approval.recoveryReadySha256));
        if (checking || executing || closing) {
          // orderedReaderDrain runs in this entry point. Check its installed
          // bytes against the original Maintenance plan independently of
          // the separate recovery executor and its readiness evidence.
          const entry = 'deploy/scripts/protected-configuration.mjs';
          required(process.argv[1] === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)) &&
            verifiedInstallationFiles(session, reports, rows, true).get(entry) === approval.executorSha256);
        }
        if (executing || historical) {
          required(digest(approval.drainIntentSha256));
          inspectIntent = drainIntentGuard({file: intentFile, request, rows, approval, binding, remote: inbox, trust});
          if (historical) inspectIntent(true);
        }
        if (checking) required(!Object.hasOwn(approval, 'drainIntentSha256'));
        if (checking || executing) required(approval.unknownCount === 0);
        else required(Array.isArray(approval.terminalClaims) &&
          approval.terminalClaims.length === (interrupted ? approval.stopped.length : prior.carriers.length) &&
          new Set(approval.terminalClaims).size === approval.terminalClaims.length && approval.terminalClaims.every(digest) &&
          digest(approval.descendantClosureSha256) && digest(approval.sqlQuietSha256) &&
          approval.remainingDescendants === 0 && approval.remainingSessions === 0 && approval.preparedTransactions === 0);
        if (interrupted) required(approval.unknownCount === 0 && !Object.hasOwn(approval, 'closureSha256'));
      }
    } else if (!preflight) {
      recordedReaders(rows, request, session, approval);
      required([approval.legacyCheckpoint, approval.rollbackInventory, approval.independentReadback].every(digest));
      if (!preparing) required(['legacyCheckpoint','rollbackInventory','independentReadback']
        .every(key => approval[key] === cut[0].details[key]));
    }
    let completion, expected, observationVerified = false;
    const readActiveApproval = async () => {
      const current = await review.read('installation-gate');
      required(isDeepStrictEqual(authenticatedHandoff(current, request, rollbackReleaseSetSha256), handoff));
      if (completion) {
        const currentCompletion = await review.read('installation-completion');
        required(isDeepStrictEqual(currentCompletion, completion) && completion.expiresAt > Date.now() + 30000);
      }
      required(handoff.expiresAt > Date.now() + 30000);
      return current;
    };
    gate.assertOwnership = async () => { await readActiveApproval(); return true; };
    const readVerifiedRecoveryHandoff = async () => {
      required(installationGate.getStore() === gate && gate.live);
      await gate.assertOwnership();
      const readiness = await requireInstallationRecovery(handoff, {session, reports, rows,
        closureSha256: binding.closureSha256, recoveryReadySha256: approval.recoveryReadySha256});
      required(observingDrain ? readiness === handoff : readiness === true);
      await gate.assertOwnership();
      required(installationGate.getStore() === gate && gate.live && handoff.expiresAt > Date.now() + 30000);
      if (observingDrain) observationVerified = true;
      else gate.ready = true;
      return Object.freeze({...handoff, recoveryReadySha256: approval.recoveryReadySha256,
        ...(binding.closureSha256 === undefined ? {} : {closureSha256: binding.closureSha256})});
    };
    // This verifies the actual drain owner only after full recovery
    // qualification. A check or closure can never authorize a stop.
    async function drainExecutorIdentity() {
      const {verifyDrainExecutorIdentity} = await import('./biometric-drain-executor.mjs');
      return verifyDrainExecutorIdentity({installationGate, gate, request, session, reports, rows, approval,
        readActiveApproval, readVerifiedRecoveryHandoff, verifiedInstallationFiles, recordedReaders});
    }
    async function requireDrainExecutor() {
      required((checking || executing || closing) && !observationOnly && !admitted && !expected &&
        installationGate.getStore() === gate && gate.ready && gate.live && !gate.started &&
        session.phase === 'TRAFFIC_BLOCKED' && installation === null && drainRequested === !closing &&
        process.argv[1] === fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url)),
        'BIOMETRIC_INSTALLATION_DRAIN_UNAVAILABLE');
      const inventory = await drainExecutorIdentity();
      const current = approval;
      if (closing) {
        required(current.terminalClaims.length === inventory.carriers.length &&
          current.remainingDescendants === 0 && current.remainingSessions === 0 &&
          current.preparedTransactions === 0 && digest(inspectIntent(true).admission));
      } else {
        required(current.unknownCount === 0 && !fs.lstatSync(intentFile, {throwIfNoEntry:false}));
        if (executing) {
          const pin = await owner.readVerifiedDefinitionPin();
          required(pin.inventorySha256 === current.inventorySha256);
        }
      }
      await gate.assertOwnership();
    }
    if (initializing) {
      // The independent issuer authenticates the archived staging decision.
      // Docker can attest the same identities, not the archived operation ID.
      const {stagedOperationId, stagedFleetSha256} = approval;
      required(digest(stagedOperationId) && digest(stagedFleetSha256) &&
        stagedOperationId !== review.operationId);
      gate.checkStagedFleet = async () => {
        required(installationGate.getStore() === gate && gate.live && gate.ready && gate.started);
        await gate.assertOwnership();
        const readers = readerRows();
        checkCreatedIdentity(readers, stagedFleetSha256);
        await gate.assertOwnership();
        return readerInventory(readers);
      };
      gate.initialize = {repository, sessionPath, deploymentId, releaseId, targetCommit, phase,
        action: 'initialize', command: 'initialize'};
      gate.readerRecovery = {closureSha256: binding.closureSha256, recoveryReadySha256: approval.recoveryReadySha256};
    }
    // Compare the unchanged base on both sides of replacement. The
    // registry itself must still be absent when inspecting the predecessor.
    function verifyReaderBase(lines) {
      const key = 'BIOMETRIC_WORKSTATIONS_JSON=';
      const entries = lines.filter(line => line.startsWith(key));
      const registry = bundle('biometricWorkstationRegistry');
      const base = registry.parseRegistryBase(settings.composeBase());
      required(entries.length === 1 && isDeepStrictEqual(registry.parseRegistryBase(entries[0].slice(key.length)), base));
      if (staging) {
        const initial = snapshot(base, {});
        try { required(sha(initial) === approval.initialMemberSha256); }
        finally { initial.fill(0); }
      }
    }
    let inspectingWorker = false;
    const workerStorage = guard => recovery.workerRecoveryStorage({
      localRoot: '/var/lib/sabalanerp/erp-worker-recovery',
      remoteRoot: path.join(remote, 'erp-worker-recovery'), memoryRoot: scratch,
      localKey: settings.checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
      remotePublicKey: settings.checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY'),
    }, guard);
    const workerMemberContext = (inventory, guard) => {
      required((executing || recovering || (staging && inspectingWorker)) && installationGate.getStore() === gate && gate.ready &&
        gate.live && !gate.started && typeof recovery.workerRecoveryStorage === 'function');
      const storage = workerStorage(guard);
      return Object.freeze({inventory, storage, guard, readVerifiedDefinitionPin: owner.readVerifiedDefinitionPin});
    };
    // Only after the verified completion append, inside the original owner.
    // The historical proof supplies data only, never today's authority.
    async function compareEnrolledWorker(pointer, record, journalAnchor) {
      required(initializing && gate.started && gate.result && completion && appended &&
        installationGate.getStore() === gate && gate.ready && gate.live);
      await gate.checkStagedFleet();
      const inventory = recordedReaders(rows, request, session, approval);
      const {workerStageLocator, readWorkerRecoveryIndex} = await import('./erp-worker-recovery-index.mjs');
      const locator = workerStageLocator(approval.inventorySha256);
      const verifier = admissionHistoryVerifier();
      const read = installationHistoryReader(remote, mount);
      const id = approval.stagedOperationId;
      required(digest(id) && id === completion.stagedOperationId);
      const historicalPin = () => {
        trust.current();
        const raw = read(id + '-installation-gate.json');
        const signed = read(id + '-installation-gate.signed');
        const decision = verifier.verify(JSON.parse(signed));
        const p = decision.proof;
        const b = p.binding;
        const evidence = p.readerRecovery;
        required(decision.format === 'sabalan-biometric-independent/v1' && decision.approved === true &&
          decision.kind === 'installation-gate' && decision.requestSha256 === sha(raw) &&
          raw.equals(Buffer.from(JSON.stringify({format:'sabalan-biometric-review/v1', kind:decision.kind,
            operationId:id, ...b}) + '\n')) && p.operationId === id && p.target === 'production' &&
          p.format === 'sabalan-biometric-installation-gate/v1' && b.command === 'installation-stage' &&
          b.workerReference === locator.reference && p.independentAdmission === approvalSha256 &&
          ['deploymentId','releaseId','targetCommit','phase','databaseOid','systemIdentifier','installation',
            'maintenanceSha256','approvalSha256','rollbackReleaseSetSha256','closureSha256']
            .every(k => b[k] === binding[k]) &&
          ['recoveryHandoff','closureSha256','rollbackReleaseSetSha256','inventorySha256','legacyCheckpoint',
            'independentReadback','rollbackInventory','recoveryReadySha256'].every(k => p[k] === approval[k]) &&
          evidence?.format === 'sabalan-biometric-reader-recovery/v1' &&
          sha(JSON.stringify(evidence)) === completion.recoveryReadySha256 &&
          evidence.inventorySha256 === approval.inventorySha256 && evidence.priorWorker === inventory.priorWorker &&
          evidence.previousBackend === inventory.previousBackend && evidence.rollbackInventory === approval.rollbackInventory &&
          evidence.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
          ['deploymentId','releaseId','targetCommit','maintenanceSha256'].every(k => evidence[k] === request[k]) &&
          digest(evidence.workerDefinitionSha256));
        const input = {...request, command:'installation-stage', heartbeat:b.heartbeat};
        required(b.installationRequestSha256 === sha(JSON.stringify(Object.keys(input).sort().map(k => [k,input[k]]))));
        const i = rows.findIndex(row => row.hash === b.heartbeat);
        required(i >= cut[0].sequence && i < rows.length - 1 &&
          rows.slice(i).every(row => row.phase === phase && row.event === 'lease-heartbeat') &&
          Date.parse(rows[i].details.leaseExpiresAt) === b.reviewExpiresAt &&
          [p.validFrom,p.expiresAt].every(Number.isSafeInteger) && p.validFrom < p.expiresAt &&
          p.validFrom <= Date.parse(appended.at) && p.expiresAt <= b.reviewExpiresAt);
        trust.current();
        return {decision:sha(signed), inventorySha256:p.inventorySha256, definitionSha256:evidence.workerDefinitionSha256};
      };
      const archived = historicalPin();
      const check = async () => {
        required(initializing && gate.live && gate.ready && gate.started && installationGate.getStore() === gate);
        await gate.assertOwnership();
        await assertProtectedErpRemoteMount(remote, backupHost, false);
        locator.recheck();
        required(isDeepStrictEqual(historicalPin(), archived) && isDeepStrictEqual(state.inspectGenerationOne(), pointer) &&
          isDeepStrictEqual(privateDocument(path.join(reports, 'biometric-registry.prepared.json'), 0o400, 1024), record));
        const enrolled = enrolledCut({rows:[...rows, appended], session, pointer, current:state.current(), record, journalAnchor});
        required(enrolled.legacyCheckpoint === approval.legacyCheckpoint &&
          enrolled.recoveryReference === completion.completed.recoveryReference);
        return gate.assertOwnership();
      };
      await check();
      const storage = workerStorage(check);
      const context = Object.freeze({inventory, guard:check, storage:Object.freeze({open:storage.open.bind(storage)}),
        async readVerifiedDefinitionPin() {
          await check();
          return {inventorySha256:archived.inventorySha256, definitionSha256:archived.definitionSha256};
        }});
      const reference = await readWorkerRecoveryIndex(context, async (bytes, previous) => {
        const observed = await gate.checkStagedFleet();
        const expected = new Map(observed.rows.map(row => [row.Config.Labels['com.docker.compose.service'], row]));
        required(expected.size === observed.rows.length);
        function compare(input, service, image) {
          const row = expected.get(service);
          required(row && row.Image === image && expected.delete(service));
          verifyReaderBase(row.Config.Env);
          const hash = verifyStagingInput(input, service, image, row.Config.Env);
          required(hash === row.Config.Labels['com.docker.compose.config-hash']);
          return hash;
        }
        const {verifyWorkerRollbackMember} = await import('./erp-worker-rollback-compose.mjs');
        const prior = await verifyWorkerRollbackMember(context, bytes, {reports, session, pin}, verifyRollbackInput,
          (input, service, image, lines) => {
            required(service === 'backend' && image === previous.backendImage);
            verifyReaderBase(lines);
            return compare(input, service, image);
          });
        required(isDeepStrictEqual(prior, previous) && await check() === true);
        withRecoveredApis(JSON.parse(bytes.toString('utf8')), inventory, (service, enrolled, input) => {
          if (enrolled) compare(input, service, inventory.readers.find(item => item.service === service)?.image);
        });
        required(expected.size === 0);
      });
      required(reference === locator.reference && await check() === true);
      await gate.checkStagedFleet();
    }
    async function inspectWorkerForStage(plan, comparisons, apiPins) {
      required(staging && !inspectingWorker && !gate.started && !gate.workerReference &&
        binding.closureSha256 === readerClosure(rows, session) &&
        approval.closureSha256 === binding.closureSha256 && request.installation === cut[0].hash);
      inspectingWorker = true;
      const inventory = recordedReaders(rows, request, session, approval);
      const guard = async () => {
        required(installationGate.getStore() === gate && gate.ready && gate.live &&
          inspectingWorker && !gate.started && !gate.workerReference && !admitted);
        await gate.assertOwnership();
        await assertProtectedErpRemoteMount(remote, backupHost, false);
        return true;
      };
      try {
        await guard();
        const {readWorkerRecoveryIndex} = await import('./erp-worker-recovery-index.mjs');
        const {verifyWorkerRollbackMember} = await import('./erp-worker-rollback-compose.mjs');
        const member = workerMemberContext(inventory, guard);
        const context = {...member, storage:Object.freeze({open:member.storage.open.bind(member.storage)})};
        let previousWorker;
        const reference = await readWorkerRecoveryIndex(context, async (bytes, previous) => {
          const prior = await verifyWorkerRollbackMember(context, bytes, {reports, session, pin}, verifyRollbackInput,
            (input, service, image, lines) => {
              required(service === 'backend' && image === plan.previousBackend && !apiPins.has('backend:true'));
              verifyReaderBase(lines);
              const hash = verifyStagingInput(input, service, image, lines);
              apiPins.set('backend:true', apiRenderPin(input, service));
              return hash;
            });
          required(isDeepStrictEqual(prior, previous) && prior.backendImage === plan.previousBackend &&
            prior.containerId === plan.worker.predecessor.id);
          previousWorker = prior;
          const original = JSON.parse(bytes.toString('utf8'));
          withRecoveredApis(original, inventory, (service, enrolled, input) => {
            const key = service + ':' + enrolled;
            required(!apiPins.has(key));
            apiPins.set(key, apiRenderPin(input, service));
          });
          verifyReaderBase(original.config.Env);
          if (plan.previousBackend === plan.candidateBackend) return;
          const {withCandidateWorkerRender} = await import('./biometric-worker-candidate-render.mjs');
          await guard();
          const images = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
            'image','inspect',plan.candidateBackend]));
          required(images.length === 1);
          await withCandidateWorkerRender({session, rows, reports, request, pin, settings, assertOwnership:guard},
            plan.worker, images[0], previous, async service => {
              required(service.image === session.controlImage &&
                isDeepStrictEqual(service.group_add, original.hostConfig.GroupAdd) &&
                service.environment.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' &&
                original.config.Env.includes('DATABASE_URL=' + service.environment.DATABASE_URL));
              const {compareCandidateStaging} = await import('./erp-worker-staging-compose.mjs');
              const definition = plan.definitions.find(item => item.service === 'backend');
              const registry = definition.staged.registry;
              await compareCandidateStaging(service, images[0], original, registry, (input, name, image, lines) => {
                verifyReaderBase(lines);
                const hash = verifyStagingInput(input, name, image, lines);
                // A render check cannot qualify the future post-migration
                // candidate container. Keep it out of the enrollment census.
                required(name === 'backend' && image === plan.candidateBackend && digest(hash) &&
                  image !== plan.enrolledWorker.image && !comparisons.has(name));
                return hash;
              });
            });
        });
        required(digest(reference) && reference === workerLocator.reference &&
          reference === approval.binding.workerReference && await guard());
        gate.workerReference = reference;
        return previousWorker;
      } finally {
        inspectingWorker = false;
      }
    }
    async function capturePreviousWorker() {
      // Only the executing owner can create a member. Observation,
      // online operations and replay must never write checkpoint state.
      required(executing && drainRequested && !admitted && !gate.workerCapture &&
        installationGate.getStore() === gate && gate.live && gate.ready && !gate.started);
      gate.workerCapture = true;
      const inventory = recordedReaders(rows, request, session, approval);
      const old = inventory.carriers.find(c => c.service === 'backend');
      let apiRows, apiSnapshot;
      const live = async () => {
        required(installationGate.getStore() === gate && gate.live && gate.ready && !gate.started &&
          drainRequested && !admitted && approval.expiresAt > Date.now() + 30000);
        await gate.assertOwnership();
        await assertProtectedErpRemoteMount(remote, backupHost, false);
        const readers = readerRows();
        const worker = readers.find(row => row.Id === old.id);
        required(worker && worker.Image === old.image && worker.State.Running &&
          worker.State.Health?.Status === 'healthy' && !worker.State.Paused && !worker.State.Restarting &&
          sha(JSON.stringify([worker.State.Pid, worker.State.StartedAt, worker.RestartCount])) === old.instanceSha256);
        preservedReaderMounts(worker, old, false);
        const apis = readers.filter(row => row.Id !== old.id);
        const observed = captureRetainedApis(inventory, worker.Config, apis);
        apiRows ??= apis;
        apiSnapshot ??= observed;
        required(isDeepStrictEqual(observed, apiSnapshot));
        const {erpWorkerSha256} = await import('./erp-api-carrier.mjs');
        required(erpWorkerSha256(worker) === inventory.priorWorker);
        await gate.assertOwnership();
        return worker;
      };
      let environmentBytes;
      try {
        const currentInspect = await live();
        verifyReaderBase(currentInspect.Config.Env);
        const images = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
          'image','inspect',old.image]));
        required(images.length === 1 && images[0].Id === old.image);
        const guard = async () => { await live(); return true; };
        const {renderPreviousWorker, observeWorkerInputs} = await import('./erp-worker-previous-release.mjs');
        const {captureIndexedWorker} = await import('./erp-worker-recovery-index.mjs');
        const {withWorkerRestoration} = await import('./erp-worker-restoration.mjs');
        const {inputs, recheck} = observeWorkerInputs({id:old.id, image:old.image, currentInspect});
        const context = Object.freeze({...workerMemberContext(inventory, guard),
          async checkRestoration(bytes, observation, trusted) {
            const fresh = await live();
            recheck();
            await withWorkerRestoration(context, bytes, {...observation, currentInspect:fresh}, trusted, async staged => {
              const config = structuredClone(fresh.Config);
              config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget);
              const host = structuredClone(fresh.HostConfig);
              host.RestartPolicy.Name = 'no';
              required(staged.image === old.image && isDeepStrictEqual(staged.config, config) &&
                isDeepStrictEqual(staged.hostConfig, host) &&
                isDeepStrictEqual(staged.registry, {type:'bind', source:registrySource, target:registryTarget,
                  read_only:true, bind:{create_host_path:false, propagation:'rprivate'}}) &&
                sha(JSON.stringify(staged.mounts.map(tuple => sha(JSON.stringify(tuple))).sort())) === old.mountsSha256);
              const {verifyWorkerRollbackMember} = await import('./erp-worker-rollback-compose.mjs');
              const previous = await verifyWorkerRollbackMember(context, bytes, {reports, session, pin}, verifyRollbackInput, verifyStagingInput);
              if (inventory.candidateBackend !== inventory.previousBackend) {
                // Compare the new base while the original Worker is still
                // live. The final schema identity is not known at this cut.
                const {withCandidateWorkerRender} = await import('./biometric-worker-candidate-render.mjs');
                const worker = {predecessor:old, image:inventory.candidateBackend, commit:session.targetCommit,
                  role:'standalone', buildId:null, command:fresh.Config.Cmd, socket:pin.socketDirectory};
                await guard();
                const candidate = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
                  'image','inspect',worker.image]));
                required(candidate.length === 1);
                await withCandidateWorkerRender({session, rows, reports, request, pin, settings, assertOwnership:guard},
                  worker, candidate[0], previous, async service => {
                    required(service.image === session.controlImage &&
                      isDeepStrictEqual(service.group_add, fresh.HostConfig.GroupAdd) &&
                      service.environment.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' &&
                      service.environment.DATABASE_URL === canonicalService.environment.DATABASE_URL);
                    const {compareCandidateStaging} = await import('./erp-worker-staging-compose.mjs');
                    await compareCandidateStaging(service, candidate[0], JSON.parse(bytes.toString('utf8')),
                      staged.registry, (input, name, image, lines) => {
                        verifyReaderBase(lines);
                        return verifyStagingInput(input, name, image, lines);
                      });
                  });
                await guard();
              }
              recheck();
            });
          },
        });
        const environmentBindSha256 = inputs.environmentBindProof.expectedSha256;
        const {canonicalService, originalOverrides, configHash} = renderPreviousWorker({
          reports, releaseId:inputs.releaseId, sourceCommit:inputs.sourceCommit, backendImage:old.image,
          nginxImage:session.rollbackReleaseSet.nginx, socketGid:pin.socketGid, environmentBindSha256});
        required(configHash === inputs.expectedComposeLabels['com.docker.compose.config-hash']);
        recheck();
        environmentBytes = readPinnedContent(envFile, environmentBindSha256, {maximum: 1024 ** 2});
        const reference = await captureIndexedWorker(context, {currentInspect, apiRows,
          immutableImageInspect: images[0], canonicalService, environmentBytes},
          {...inputs, deploymentId, inventorySha256:approval.inventorySha256, originalOverrides});
        required(digest(reference) && await guard());
        recheck();
        gate.workerReference = reference;
        return reference;
      } catch {
        throw new Error('ERP_WORKER_CAPTURE_UNPROVEN');
      } finally { environmentBytes?.fill(0); }
    }
    const owner = Object.freeze({
      assertOwnership: gate.assertOwnership,
      readVerifiedRecoveryHandoff,
      async readVerifiedDefinitionPin() {
        required((checking || executing || recovering || (staging && inspectingWorker)) && installationGate.getStore() === gate && gate.live &&
          gate.ready && !gate.started && !admitted);
        // The signed read brackets verification with live lease checks.
        const current = await readActiveApproval();
        const prior = recordedReaders(rows, request, session, current);
        const evidence = current.readerRecovery;
        required(isDeepStrictEqual(current, approval) && current.expiresAt > Date.now() + 30000 &&
          evidence?.format === 'sabalan-biometric-reader-recovery/v1' &&
          sha(JSON.stringify(evidence)) === current.recoveryReadySha256 &&
          evidence.inventorySha256 === current.inventorySha256 &&
          evidence.priorWorker === prior.priorWorker && evidence.previousBackend === prior.previousBackend &&
          evidence.rollbackInventory === current.rollbackInventory &&
          ['deploymentId','releaseId','targetCommit','maintenanceSha256'].every(key => evidence[key] === request[key]) &&
          digest(evidence.workerDefinitionSha256));
        return Object.freeze({inventorySha256: current.inventorySha256,
          definitionSha256: evidence.workerDefinitionSha256});
      },
      async readVerifiedDrainAdmission() {
        required((checking || executing) && installationGate.getStore() === gate && gate.ready && !drainRequested);
        drainRequested = true;
        await gate.assertOwnership();
        const {inventorySha256, rollbackInventory, independentReadback, expiresAt, recoveryHandoff,
          unknownCount, executorSha256, recoveryReadySha256} = approval;
        // A signed measurement cannot supply the live, qualified drain executor.
        await requireDrainExecutor();
        if (executing) {
          const reference = await capturePreviousWorker();
          required(digest(reference) && reference === gate.workerReference);
        }
        await gate.assertOwnership();
        admitted = executing;
        expected = {heartbeat, inventorySha256, rollbackInventory, independentReadback, expiresAt, recoveryHandoff,
          unknownCount, executorSha256, recoveryReadySha256};
        return executing ? {...expected, drainIntentSha256: approval.drainIntentSha256} : {...expected};
      },
      // Observation only, including when the prefix covers the whole fleet.
      // No drain executor, journal append, or permission to restart a reader.
      async readVerifiedInterruptedDrain() {
        required(interrupted && installationGate.getStore() === gate && !drainRequested &&
          (observingDrain ? observationVerified && !gate.ready : gate.ready));
        drainRequested = true;
        await gate.assertOwnership();
        const {drainIntentSha256, admission} = inspectIntent(true);
        const {inventorySha256, rollbackInventory, recoveryHandoff, independentReadback, expiresAt,
          executorSha256, recoveryReadySha256, stopped, terminalClaims, finished, descendantClosureSha256,
          sqlQuietSha256, unknownCount, remainingDescendants, remainingSessions, preparedTransactions} = approval;
        required(digest(admission) && admission !== independentReadback &&
          (!Object.hasOwn(approval, 'admission') || approval.admission === admission));
        await gate.assertOwnership();
        expected = {expiresAt};
        if (recovering) {
          // No publication or recapture after a stop. Resolve the original
          // object only under the verified interruption and its live lease.
          const inventory = await drainExecutorIdentity();
          if (stopped.includes(inventory.carriers.find(row => row.service === 'backend').id)) {
            const {readWorkerRecoveryIndex} = await import('./erp-worker-recovery-index.mjs');
            const guard = async () => {
              required(installationGate.getStore() === gate && gate.ready && gate.live && !gate.started &&
                !steps && approval.expiresAt > Date.now() + 30000);
              await gate.assertOwnership();
              await assertProtectedErpRemoteMount(remote, backupHost, false);
              required(inspectIntent(true).admission === admission);
              return true;
            };
            await guard();
            const context = workerMemberContext(inventory, guard);
            const old = inventory.carriers.find(item => item.service === 'backend');
            gate.workerReference = await readWorkerRecoveryIndex(context, async (bytes, previous) => {
              // This interruption resumes the original container. Compare
              // its effective state without requiring a replacement render.
              const saved = JSON.parse(bytes.toString('utf8'));
              const matches = readerRows().filter(row => row.Id === old.id);
              const [row] = matches;
              required(matches.length === 1 && row.Name === '/sabalanerp-backend-1' &&
                row.Image === old.image && row.State.Status === 'exited' && row.State.Pid === 0 &&
                row.State.Running === false && row.State.Error === '' && row.State.ExitCode === 0 &&
                !row.State.Restarting && !row.State.Paused && !row.State.OOMKilled && !row.State.Dead &&
                previous.containerId === old.id && previous.backendImage === session.rollbackReleaseSet.backend &&
                previous.startedAt === row.State.StartedAt &&
                previous.configHash === row.Config.Labels['com.docker.compose.config-hash'] &&
                sha(JSON.stringify([row.State.StartedAt, row.RestartCount])) === old.lifetimeSha256 &&
                isDeepStrictEqual(row.Config, saved.config) && isDeepStrictEqual(row.HostConfig, saved.hostConfig));
              preservedReaderMounts(row, old, false);
            });
            required(digest(gate.workerReference) && await guard());
          }
          const {erpWorkerSha256} = await import('./erp-api-carrier.mjs');
          const {verifyApiReturn} = await import('./biometric-reader-recovery-pin.mjs');
          await gate.assertOwnership();
          steps = readerRecoverySteps({reports, remote: inbox, trust, request, binding, approval,
            entry: rows.find(row => row.event === inventoryEvent).details, admission, guard: gate.assertOwnership,
            erpWorkerSha256, verifyApiReturn});
          await gate.assertOwnership();
        }
        return structuredClone({heartbeat, inventorySha256, rollbackInventory, recoveryHandoff, independentReadback,
          expiresAt, drainIntentSha256, admission, executorSha256, recoveryReadySha256, stopped, terminalClaims, finished,
          descendantClosureSha256, sqlQuietSha256, unknownCount, remainingDescendants, remainingSessions, preparedTransactions});
      },
      async readVerifiedReaderClosure() {
        required(closing && installationGate.getStore() === gate && gate.ready && !expected);
        await gate.assertOwnership();
        await requireDrainExecutor();
        await gate.assertOwnership();
        const {inventorySha256, rollbackInventory, terminalClaims, descendantClosureSha256, sqlQuietSha256,
          independentReadback, expiresAt, recoveryHandoff, executorSha256, recoveryReadySha256,
          remainingDescendants, remainingSessions, preparedTransactions} = approval;
        // Only the archived execution authorized this intent. Keep both
        // values out of the closure journal's canonical details.
        const {drainIntentSha256, admission} = inspectIntent(true);
        required(digest(admission) && admission !== independentReadback &&
          (!Object.hasOwn(approval, 'admission') || approval.admission === admission));
        expected = {heartbeat, inventorySha256, rollbackInventory, terminalClaims, descendantClosureSha256,
          sqlQuietSha256, independentReadback};
        return {...structuredClone(expected), expiresAt, recoveryHandoff, executorSha256, recoveryReadySha256,
          drainIntentSha256, admission, remainingDescendants, remainingSessions, preparedTransactions};
      },
      async readVerifiedReaderInventory() {
        required(capturing && installationGate.getStore() === gate && gate.ready && !expected);
        await gate.assertOwnership();
        const {inventorySha256, rollbackInventory, independentReadback, expiresAt} = approval;
        expected = {inventorySha256, rollbackInventory, independentReadback};
        return {...expected, expiresAt};
      },
      async stageApprovedCarriers(stagingPlan) {
        required(staging && installationGate.getStore() === gate && gate.live && gate.ready && !gate.started);
        required(!gate.stageRequested);
        gate.stageRequested = true;
        await gate.assertOwnership();
        required(stagingPlan && Object.isFrozen(stagingPlan) && Array.isArray(stagingPlan.readers) &&
          Object.isFrozen(stagingPlan.readers) && stagingPlan.readers.every(item => item && Object.isFrozen(item) &&
            Object.isFrozen(item.prior) && Object.isFrozen(item.staged)));
        gate.staged = await stageInstallationFleet({session, rows, reports, request, pin, settings, approval, review,
          stagingPlan: structuredClone(stagingPlan), assertOwnership: gate.assertOwnership}, inspectWorkerForStage);
        return gate.assertOwnership();
      },
      async withVerifiedStagedFleet(callback) {
        required(staging && installationGate.getStore() === gate && gate.live && gate.ready && gate.staged &&
          !gate.inspectionStarted && typeof callback === 'function');
        gate.inspectionStarted = true;
        try {
          await gate.staged.inspect(callback);
          gate.inspectionComplete = true;
        } catch {
          throw new Error('BIOMETRIC_STAGED_FLEET_UNPROVEN');
        }
      },
      async readVerifiedInstallationPreparation() {
        required(preparing && gate.ready && !expected);
        await gate.assertOwnership();
        const {legacyCheckpoint, rollbackInventory, independentReadback, expiresAt} = approval;
        expected = {format: 'sabalan-biometric-installation/v1', releaseId, targetCommit,
          legacyCheckpoint, rollbackInventory, independentReadback};
        return {legacyCheckpoint, rollbackInventory, independentReadback, expiresAt};
      },
      async readVerifiedInstallationCompletion(value) {
        required(initializing && gate.ready && gate.result && !completion);
        await gate.assertOwnership();
        const {operationId, generation, recoveryReference, journalAnchor} = gate.result;
        const completed = {installation, operationId, generation, recoveryReference, journalAnchor};
        required(generation === 1 && gate.result.reference === recoveryReference &&
          [operationId, recoveryReference, journalAnchor].every(digest) &&
          recoveryReference !== approval.legacyCheckpoint && isDeepStrictEqual(value, completed));
        await gate.checkStagedFleet();
        await review.request('installation-completion', {completed});
        await requestIndependentReview(review, 'installation-initialize', 'installation-completion');
        completion = await review.read('installation-completion');
        required(completion.stagedOperationId === approval.stagedOperationId &&
          completion.stagedFleetSha256 === approval.stagedFleetSha256 &&
          isDeepStrictEqual(completion.completed, completed) && digest(completion.independentReadback) &&
          completion.independentReadback !== cut[0].details.independentReadback &&
          completion.closureSha256 === binding.closureSha256 &&
          completion.recoveryReadySha256 === approval.recoveryReadySha256 &&
          completion.independentAdmission === approvalSha256 &&
          completion.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
          completion.recoveryHandoff === approval.recoveryHandoff && completion.expiresAt <= approval.expiresAt);
        await gate.checkStagedFleet();
        expected = {format: 'sabalan-biometric-installation-completed/v1', releaseId, targetCommit,
          ...completed, independentReadback: completion.independentReadback};
        return structuredClone(completion);
      },
    });
    await gate.assertOwnership();
    return await installationGate.run(gate, async () => {
      const value = await work(observationOnly ? Object.freeze({
        assertOwnership: owner.assertOwnership,
        readVerifiedRecoveryHandoff: owner.readVerifiedRecoveryHandoff,
        readVerifiedInterruptedDrain: owner.readVerifiedInterruptedDrain,
        ...(recovering ? {async readVerifiedReaderRecoveryStep() {
          required(installationGate.getStore() === gate && gate.ready && steps);
          return steps.read();
        }} : {}),
      }) : owner);
      if (observationOnly) required(value === undefined);
      if (recovering) {
        required(steps);
        await steps.finish();
      }
      required(observingDrain ? observationVerified && !gate.ready && !gate.started : gate.ready);
      if (staging) {
        required(gate.started && gate.inspectionComplete);
        await gate.staged.recheck();
      }
      // Finish the post-append readback before leaving AsyncLocalStorage.
      // The staged reader check requires this exact still-live owner.
      if (checking || executing || interrupted) required(expected && expected.expiresAt > Date.now() + 30000);
      if (executing) inspectIntent(true);
      if (capturing || closing || preparing || initializing) {
        const observed = await validateDeploymentHostJournal(journal);
        appended = observed.at(-1);
        if (capturing) {
          required(expected);
          const inventory = recordedReaders(observed, request, session, approval, true);
          expected = {inventory, ...expected};
        }
        required(expected && observed.length === rows.length + 1 && appended.previousHash === heartbeat &&
          Date.parse(appended.at) >= (completion ?? approval).validFrom &&
          Date.parse(appended.at) < (completion ?? approval).expiresAt &&
          appended.deploymentId === deploymentId && appended.phase === phase &&
          appended.event === (capturing ? inventoryEvent : closing ? drainEvent : preparing ? 'biometric-installation-prepared' : 'biometric-installation-completed') &&
          isDeepStrictEqual(appended.details, expected));
        if (initializing) {
          // The signed completion precedes the append. Only now is the original
          // heartbeat historical. Re-read both copies of the original seal while
          // the outer owner still fences the exact appended journal and lease.
          await gate.assertOwnership();
          await assertProtectedErpRemoteMount(remote, backupHost, false);
          const {challenge, baseline, sealed, evidenceSha256, localRoot, remoteRoot} = gate.initialSeal;
          const {operationId, generation, recoveryReference, journalAnchor} = appended.details;
          const pointer = state.inspectGenerationOne();
          const record = privateDocument(path.join(reports, 'biometric-registry.prepared.json'), 0o400, 1024);
          required(pointer?.pending === null && isDeepStrictEqual(pointer.value, {generation, recoveryReference}) &&
            isDeepStrictEqual(record, sealed) && record.operationId === operationId && record.reference === recoveryReference &&
            challenge.heartbeat === heartbeat && challenge.leaseExpiresAt === deadline &&
            challenge.installation === installation && challenge.closureSha256 === binding.closureSha256 &&
            challenge.databaseOid === pin.databaseOid && challenge.systemIdentifier === pin.systemIdentifier &&
            remoteRoot === path.join(remote, 'biometric-registry') && fs.statSync(remoteRoot).dev === mount.dev);
          const registry = bundle('biometricWorkstationRegistry');
          const base = registry.parseRegistryBase(settings.composeBase());
          required(sha(snapshot(base, {})) === baseline && isDeepStrictEqual(fs.readdirSync(registrySource), ['workstations.json']) &&
            isDeepStrictEqual(registry.readRegistry(registrySource, base, true), {}));
          const history = installationHistory(remoteRoot, trust, challenge, observed, record, cut[0], baseline);
          const evidence = pointerEvidence({local: localRoot, remote: remoteRoot, trust, challenge, rows: observed,
            record, journalAnchor, history, linkedTemporary: false, sessionPath, rollbackReleaseSetSha256,
            staged: {operationId: approval.stagedOperationId, stagedFleetSha256: approval.stagedFleetSha256,
              recoveryReadySha256:approval.recoveryReadySha256, recoveryHandoff:approval.recoveryHandoff}});
          required(evidence.writer === operationId && evidence.localSha256 === evidenceSha256 &&
            evidence.remoteSha256 === evidenceSha256 && evidence.uploadSha256 === null &&
            isDeepStrictEqual(state.inspectGenerationOne(), pointer));
          const enrolled = enrolledCut({rows: observed, session, pointer, current: state.current(), record, journalAnchor});
          required(enrolled.legacyCheckpoint === approval.legacyCheckpoint &&
            enrolled.recoveryReference === completion.completed.recoveryReference);
          await compareEnrolledWorker(pointer, record, journalAnchor);
          // Finish the local comparison synchronously inside this live owner.
          // Only the two pins and the identity of this verified append cross it.
          await gate.assertOwnership();
          required(typeof value === 'function' && completion.operationId === review.operationId &&
            isDeepStrictEqual(state.inspectGenerationOne(), pointer));
          required(value(Object.freeze({ ...enrolled, completionHash: appended.hash,
            completionOperationId: review.operationId })) === undefined);
          await gate.assertOwnership();
          required(isDeepStrictEqual(state.inspectGenerationOne(), pointer));
          return;
        }
      }
      await gate.assertOwnership();
      return value;
    });
  } catch (error) {
    if (['BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE','BIOMETRIC_INSTALLATION_DRAIN_UNAVAILABLE',
      'BIOMETRIC_INSTALLATION_STAGER_UNAVAILABLE'].includes(error?.message))
      throw new Error(error.message);
    throw new Error('BIOMETRIC_INSTALLATION_AUTHORITY_UNAVAILABLE');
  } finally { gate.live = false; delete gate.staged; }
}
export const isInstallationOwner = owner => installers.has(owner);
function installationRequest(request) {
  required(isDeepStrictEqual(Object.keys(request ?? {}).sort(),
    ['action','command','deploymentId','phase','releaseId','repository','sessionPath','targetCommit']),
    'BIOMETRIC_INSTALLATION_REQUEST_INVALID');
  return Object.freeze({...request});
}
export async function initializeBiometricMaintenance(request) {
  const gate = installationGate.getStore();
  const input = installationRequest(request);
  required(gate && gate.live && gate.ready && !gate.started && isDeepStrictEqual(input, gate.initialize),
    'BIOMETRIC_INSTALLATION_GATE_REQUIRED');
  gate.started = true;
  await gate.assertOwnership();
  const result = await withHost(input, firstInstallWork, firstInstall);
  gate.result = Object.freeze({...result});
  await gate.assertOwnership();
  return result;
}
export function inspectBiometricInstallation(request) {
  return withHost(installationRequest(request), undefined, inspectInstall);
}
export function inspectEarlyBiometricInstallation(request) {
  return withHost(installationRequest(request), undefined, inspectEarly);
}
export function reconcileBiometricInstallationPointer(request) {
  const {approvalSha256, ...identity} = request;
  required(digest(approvalSha256));
  return withHost(Object.freeze({...installationRequest(identity), approvalSha256}), undefined, reconcilePointer);
}
async function firstInstallWork(owner, registry, recovery) {
  const controller = {withProtectedLease(operation, id, work) {
    required(operation === 'initialize' && id === undefined && installers.has(owner));
    return work(owner);
  }};
  return runProtectedBiometricOperation(controller, registry, recovery, 'initialize');
}

// Negative diagnostic only. A missing row means absent from the project
// census, never absence from Docker. A created row is not an admitted fleet.
async function inspectPartialReplacement({session, sessionPath, rows, pin, remote, mount, trust, guard, checkLiveHost,
  recovery, settings, memoryRoot, owner}) {
  await guard();
  // The diagnostic applies only to the two-reader replacement. Preserve
  // ordinary inspection of a valid single-reader deployment.
  const recorded = rows.find(row => row.event === inventoryEvent)?.details?.inventory;
  if (recorded?.carriers?.length !== 2 || recorded.previousBackend === recorded.candidateBackend) return;
  const history = legacyHistory(rows);
  const originalRows = history?.before ?? rows;
  if (history) required(history.before.at(-1)?.event === 'lease-heartbeat' &&
    history.before.at(-1).phase === session.phase);
  const first = readerCensus();
  // A sealed pair is also the successful staging state. Only the private
  // interruption channel may ask for a hold on this otherwise valid shape.
  const pairedHold = (owner === earlyReturnMode || history?.intentOnly || process.env.SABALAN_EXPECT_READER_INVENTORY_SHA256 !== undefined) &&
    first.length === 2 && first.every(row => row.State.Status === 'created');
  if (!history && !pairedHold && first.length !== 1 && !(first.length === 2 &&
      first.some(row => row.State.Status === 'created') && first.some(row => row.State.Status === 'exited'))) return;
  const {bindInstallationRecoveryPrefix} = await import('./erp-installation-recovery-prefix.mjs');
  const observePrefix = bindInstallationRecoveryPrefix({settings, session});
  const {deploymentId, releaseId, targetCommit, phase} = session;
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  required(phase === 'MUTATION_STARTED' && cuts.length === 1 && cuts[0].phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    !rows.some(row => ['ROLLBACK_STARTED','RELEASE_STARTED','TRAFFIC_OPENED'].includes(row.phase) ||
      ['biometric-installation-completed','protected-configuration-verified'].includes(row.event)));
  const cut = cuts[0];
  const maintenanceSha256 = session.maintenanceImages.planSha256;
  const rollbackReleaseSetSha256 = installationRollbackPin({targetCommit, maintenanceSha256}, session, rows[0].details);
  const closureSha256 = readerClosure(rows, session);
  const read = installationHistoryReader(remote, mount);
  const verifier = admissionHistoryVerifier();
  let stageOperationId;
  const observe = census => {
    trust.current();
    const matches = [];
    for (const name of fs.readdirSync(remote)) {
      if (!/^[a-f0-9]{64}-installation-gate[.]json$/.test(name)) continue;
      const raw = read(name);
      const {format, kind, operationId, ...binding} = JSON.parse(raw);
      if (binding.deploymentId !== deploymentId || binding.command !== 'installation-stage') continue;
      const expected = {deploymentId, releaseId, targetCommit, phase, maintenanceSha256, rollbackReleaseSetSha256,
        installation:cut.hash, closureSha256, databaseOid:pin.databaseOid, systemIdentifier:pin.systemIdentifier};
      required(format === 'sabalan-biometric-review/v1' && kind === 'installation-gate' &&
        operationId === name.slice(0,64) && digest(binding.approvalSha256) && digest(binding.workerReference) &&
        Object.keys(expected).every(k => binding[k] === expected[k]));
      const request = {repository,sessionPath,phase,command:binding.command,approvalSha256:binding.approvalSha256,
        maintenanceSha256,deploymentId,releaseId,targetCommit,heartbeat:binding.heartbeat,installation:cut.hash};
      const index = originalRows.findIndex(row => row.hash === binding.heartbeat);
      required(index >= cut.sequence && index < originalRows.length - 1 &&
        originalRows.slice(index).every(row => row.phase === phase && row.event === 'lease-heartbeat') &&
        Date.parse(rows[index].details.leaseExpiresAt) === binding.reviewExpiresAt &&
        binding.installationRequestSha256 === sha(JSON.stringify(Object.keys(request).sort().map(k => [k,request[k]]))));
      const signed = read(operationId + '-installation-gate.signed');
      const decision = verifier.verify(JSON.parse(signed));
      const p = decision.proof;
      required(decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind &&
        decision.approved === true && decision.requestSha256 === sha(raw) &&
        p.operationId === operationId && p.target === 'production' && isDeepStrictEqual(p.binding,binding) &&
        p.format === 'sabalan-biometric-installation-gate/v1' && p.independentAdmission === binding.approvalSha256 &&
        p.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
        [p.validFrom,p.expiresAt].every(Number.isSafeInteger) && p.validFrom < p.expiresAt &&
        p.validFrom <= Date.now() && p.expiresAt <= binding.reviewExpiresAt &&
        ['legacyCheckpoint','rollbackInventory','independentReadback'].every(k => p[k] === cut.details[k]) &&
        p.readerRecovery?.inventorySha256 === p.inventorySha256 && digest(p.readerRecovery.workerDefinitionSha256) &&
        sha(JSON.stringify(p.readerRecovery)) === p.recoveryReadySha256);
      const inventory = recordedReaders(rows,request,session,p);
      const evidence = p.readerRecovery;
      required(inventory.carriers.length === 2 && inventory.previousBackend !== inventory.candidateBackend &&
        evidence.format === 'sabalan-biometric-reader-recovery/v1' &&
        evidence.priorWorker === inventory.priorWorker && evidence.previousBackend === inventory.previousBackend &&
        evidence.rollbackInventory === p.rollbackInventory && evidence.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
        evidence.publicationSha256 === inventory.publicationSha256 && isDeepStrictEqual(evidence.readers,inventory.readers) &&
        ['deploymentId','releaseId','targetCommit','maintenanceSha256'].every(k => evidence[k] === request[k]));
      const worker = enrollmentWorker(inventory,p.validFrom);
      if (history && !history.intentOnly) {
        // Reconstruct only from the original authenticated cut. The journal's
        // facts are evidence for comparison, never independent admission.
        const {facts, reason} = history.prior;
        observePrefix({decision, inventory, facts});
        const prior = {decision:sha(signed), facts, reference:binding.workerReference,
          inventorySha256:p.inventorySha256, definitionSha256:evidence.workerDefinitionSha256, reason};
        required(isDeepStrictEqual(prior, history.prior));
        matches.push(prior);
        continue;
      }
      const remaining = new Map(inventory.carriers.map(old => [old.service,old]));
      const seen = new Set();
      const facts = census.map(row => {
        const {Config:config, State:state, HostConfig:host} = row;
        const service = config.Labels['com.docker.compose.service'];
        const old = remaining.get(service);
        const backend = service === 'backend';
        required(old && remaining.delete(service) && digest(row.Id) && !seen.has(row.Id) &&
          row.Name === '/sabalanerp-' + service + '-1' && row.Image === old.image && config.Image === old.image &&
          config.Labels['com.docker.compose.project'] === 'sabalanerp' &&
          config.Labels['com.docker.compose.oneoff'] === 'False' && !host.Privileged && !host.AutoRemove &&
          !host.PublishAllPorts && !host.PidMode && !host.Init && !host.CapAdd?.length && !Object.keys(host.PortBindings ?? {}).length);
        seen.add(row.Id);
        if (backend) required(row.Image === worker.image && config.Labels['io.sabalan.performance.source-commit'] === worker.commit);
        else {
          const reader = inventory.readers.find(item => item.service === service);
          required(reader.image === row.Image && config.Labels['io.sabalan.browser.build-id'] === reader.buildId &&
            config.Env.includes('ERP_API_BUILD_ID=' + reader.buildId) &&
            isDeepStrictEqual(config.Env.filter(line => line.startsWith('ERP_API_WORKER_SHA256=')),
              ['ERP_API_WORKER_SHA256=' + (row.Id === old.id ?
                configuredRetainedWorker(old, inventory.priorWorker) : inventory.priorWorker)]));
        }
        const created = row.Id !== old.id;
        preservedReaderMounts(row,old,created);
        if (created) {
          requireNeverStartedReader(row);
          required(inventory.carriers.every(c => c.id !== row.Id));
          const bind = row.Mounts.find(m => m.Destination === registryTarget);
          required(bind.Type === 'bind' && bind.Source === registrySource && bind.RW === false &&
            bind.Propagation === 'rprivate' && config.Env.includes('BIOMETRIC_WORKSTATION_REGISTRY_DIR=' + registryTarget));
        } else required(state.Status === 'exited' && state.ExitCode === 0 && state.Pid === 0 && state.Error === '' &&
          [state.Running,state.Restarting,state.Paused,state.Dead,state.OOMKilled].every(v => v === false) &&
          sha(JSON.stringify([state.StartedAt,row.RestartCount])) === old.lifetimeSha256 &&
          !config.Env.some(line => line.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=')));
        return [service,row.Id,created,state.FinishedAt];
      });
      const missing = [...remaining.keys()];
      const changed = facts.filter(item => item[2]);
      const prefix = observePrefix({decision, inventory, facts});
      const pair = pairedHold && !missing.length && changed.length === 2 && prefix.prefix === 4;
      required(prefix.vacant === (missing[0] ?? null) && prefix.createdIds.length === changed.length &&
        (pair || missing.length === 1 || (!missing.length && changed.length === 1)));
      const role = (missing[0] ?? changed[0][0]) === 'backend' ? 'WORKER' : 'API';
      const status = missing.length ? 'CENSUS_GAP' : 'CREATED_PEER_EXITED';
      stageOperationId ??= operationId;
      required(stageOperationId === operationId);
      matches.push({decision:sha(signed), facts, reference:binding.workerReference,
        inventorySha256:p.inventorySha256, definitionSha256:evidence.workerDefinitionSha256,
        reason:pair ? 'BIOMETRIC_ENROLLMENT_PAIR_CREATED_HOLD' : 'BIOMETRIC_ENROLLMENT_' + role + '_' + status + '_HOLD'});
    }
    trust.current();
    required(matches.length === 1);
    return matches[0];
  };
  const prior = observe(first);
  // An intent can survive a crash before any Engine response. Only
  // classify the unchanged pre-create cut, never infer a created ID.
  if (history?.intentOnly) required(isDeepStrictEqual(prior, history.prior));
  await guard();
  const second = readerCensus();
  required(isDeepStrictEqual(first,second) && isDeepStrictEqual(prior,observe(second)));
  await guard();
  // This is the pre-enrollment inspection owner only. Historical approval
  // pins the input bytes. Neither a valid render nor a census gap authorizes
  // replacement, restoration, startup or a successful inspection result.
  const {workerStageLocator} = await import('./erp-worker-recovery-index.mjs');
  const {bindLegacyTransition} = await import('./biometric-legacy-transition.mjs');
  const locator = workerStageLocator(prior.inventorySha256);
  const check = async () => {
    await guard();
    locator.recheck();
    required(locator.reference === prior.reference && sha(JSON.stringify(recorded)) === prior.inventorySha256);
    return true;
  };
  const recheck = async () => {
    await check();
    const current = readerCensus();
    required(isDeepStrictEqual(current, first) && isDeepStrictEqual(observe(current), prior));
    await check();
  };
  await recheck();
  required(typeof recovery.workerRecoveryStorage === 'function');
  const storage = recovery.workerRecoveryStorage({
    localRoot:'/var/lib/sabalanerp/erp-worker-recovery', remoteRoot:path.join(remote,'erp-worker-recovery'),
    memoryRoot, localKey:settings.checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
    remotePublicKey:settings.checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY'),
  }, check);
  const context = Object.freeze({inventory:recorded, guard:check,
    storage:Object.freeze({open:storage.open.bind(storage)}),
    async readVerifiedDefinitionPin() {
      await check();
      required(isDeepStrictEqual(observe(first), prior));
      await check();
      return {inventorySha256:prior.inventorySha256, definitionSha256:prior.definitionSha256};
    }});
  if (history && !history.intentOnly) {
    const {legacyRestorePlan} = await import('./biometric-legacy-restore-plan.mjs');
    const {verifyLegacyReplay} = await import('./biometric-legacy-replay.mjs');
    const {checkLegacyReplayNames} = await import('./biometric-legacy-name-check.mjs');
    let accepted;
    const plan = await legacyRestorePlan({context, prior, session, reports:settings.reports, pin, recheck,
      verifyRollbackInput, verifyStagingInput,
      inspectInputs(preview, worker, api, metadata) {
        required(!accepted && checkLiveHost() === true);
        const createdIds = legacyJournalPrefix({plan:preview, inventory:recorded, prior,
          before:history.before, rows:history.rows});
        verifyLegacyReplay({plan:preview, inventory:recorded, prior, createdIds, census:first, metadata}, worker, api);
        required(checkLiveHost() === true);
        accepted = {preview, createdIds};
      }});
    required(accepted && isDeepStrictEqual(accepted.preview, plan));
    await checkLegacyReplayNames(plan, recorded, accepted.createdIds, recheck);
    await recheck();
    // Do not emit a normal interrupted-staging frame or advance the phase.
    throw new Error(accepted.createdIds.size === plan.readers.length ?
      'ERP_LEGACY_RECREATED_STOPPED_HOLD' : 'ERP_LEGACY_RECREATED_PARTIAL_HOLD');
  }
  const transition = await bindLegacyTransition({context, prior, session, reports:settings.reports, pin, recheck, execute, checkLiveHost,
    verifyRollbackInput, verifyStagingInput}, first, readerCensus);
  const {plan} = transition;
  required(plan.reference === prior.reference && plan.decision === prior.decision &&
    plan.inventorySha256 === prior.inventorySha256);
  const {observeLegacyNames} = await import('./biometric-legacy-name-check.mjs');
  const names = await observeLegacyNames(plan, recorded, transition.recheck);
  required(names.length === plan.readers.length && names.every((item, index) =>
    item.service === plan.readers[index].service && !item.previousIdPresent &&
    item.occupied === (plan.readers[index].state === 'created')), 'ERP_LEGACY_READER_NAME_CONFLICT');
  await recheck();
  if (history?.intentOnly) {
    const ids = legacyJournalPrefix({plan, inventory:recorded, prior,
      before:history.before, rows:history.rows});
    required(ids.size === 0);
    await transition.recheck();
    throw new Error('ERP_LEGACY_INTENT_ONLY_HOLD');
  }
  if (owner === earlyReturnMode) {
    required(!history && digest(stageOperationId));
    return {transition,inventory:recorded,prior,stageOperationId};
  }
  // This private comparison is specific to the pre-seal interruption
  // inspection. No ordinary command is allowed to consume it as admission.
  const expected = process.env.SABALAN_EXPECT_READER_INVENTORY_SHA256;
  if (expected !== undefined) {
    required(digest(expected) && expected === prior.inventorySha256);
    const fd = Number(process.env.SABALAN_READER_HOLD_FD);
    required(Number.isSafeInteger(fd) && fd > 2 && fd !== 9 && fs.fstatSync(fd).isFIFO());
    const facts = [...prior.facts].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
    const frame = Buffer.from(expected + ' ' + sha(JSON.stringify(facts)) + '\n', 'ascii');
    await recheck();
    required(fs.writeSync(fd, frame) === frame.length);
  }
  throw new Error(prior.reason);
}

// Read-only entry. No consumer or storage callback crosses this boundary.
export async function renderEnrolledRelease(request, frame) {
  const {decodeReleaseOwnerInput} = await import('./erp-release-owner-input.mjs');
  const input = decodeReleaseOwnerInput(frame);
  return withHost(request, input, releaseRender);
}

// The parent owns the lease and the original selection. Neither the FD
// number nor a matching render hash confers authority to replace a Worker.
export async function stageEnrolledRelease(request, frame) {
  const runner = fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url));
  required(request.command === 'release-worker-stage' &&
    isDeepStrictEqual(process.execArgv, ['--input-type=module']) &&
    isDeepStrictEqual(process.argv.slice(1), [runner, request.command, repository, request.sessionPath,
      request.deploymentId, request.releaseId, request.targetCommit, 'RELEASE_STARTED']));
  const {decodeReleaseOwnerInput} = await import('./erp-release-owner-input.mjs');
  const input = decodeReleaseOwnerInput(frame);
  const number = process.env.SABALAN_WORKER_STAGE_FD;
  delete process.env.SABALAN_WORKER_STAGE_FD;
  required(/^[1-9][0-9]{0,6}$/.test(number));
  const fd = Number(number);
  const parent = process.ppid;
  required(fd > 2 && fd !== 9 && parent > 1);
  const group = fs.readFileSync('/proc/self/cgroup','ascii');
  required(/^0::\/system\.slice\/sabalan-erp-[0-9a-f]{64}\.service\n$/.test(group));
  const peer = () => {
    const proc = '/proc/' + parent;
    const channel = fs.fstatSync(fd,{bigint:true});
    const held = fs.fstatSync(9,{bigint:true});
    const owner = fs.statSync(proc + '/fd/9',{bigint:true});
    const locks = fs.readFileSync(proc + '/fdinfo/9','ascii').split('\n').filter(line => line.startsWith('lock:'));
    required(process.ppid === parent && channel.isSocket() && channel.uid === 0n &&
      fs.readFileSync(proc + '/cgroup','ascii') === group &&
      fs.realpathSync(proc + '/exe') === fs.realpathSync('/usr/bin/python3') &&
      held.dev === owner.dev && held.ino === owner.ino && locks.length === 1 &&
      locks[0].trim().split(/\s+/).slice(2,6).join(' ') === 'FLOCK ADVISORY WRITE ' + parent);
    return [channel.dev,channel.ino,held.dev,held.ino];
  };
  const initial = peer();
  const check = () => required(isDeepStrictEqual(peer(),initial));
  const read = () => {
    const raw = Buffer.alloc(128);
    const count = fs.readSync(fd, raw);
    required(count > 0 && count < raw.length);
    return raw.subarray(0,count);
  };
  try {
    const expectedHash = read().toString('latin1');
    required(digest(expectedHash));
    const steps = ['intent','removed','created'];
    const acknowledge = (step, id) => {
      check();
      required(steps.shift() === step && digest(id));
      const data = Buffer.from(step + ' ' + id, 'ascii');
      required(fs.writeSync(fd, data) === data.length && read().equals(data));
      check();
    };
    const id = await withHost(request, {input, check, expectedHash, acknowledge}, releaseStage);
    required(!steps.length && digest(id));
    check();
    return id;
  } finally { fs.closeSync(fd); }
}

const earlyReturnMode = Symbol();
export async function restoreEarlyCarriers(request,work) {
  const runner = fileURLToPath(new URL('./protected-configuration.mjs',import.meta.url));
  required(request.command === 'early-rollback-carriers' && request.phase === 'MUTATION_STARTED' &&
    request.action === 'return' && isDeepStrictEqual(process.execArgv,['--input-type=module']) &&
    isDeepStrictEqual(process.argv.slice(1),[runner,request.command,repository,request.sessionPath,
      request.deploymentId,request.releaseId,request.targetCommit,request.phase,request.maintenanceSha256]));
  return withHost(Object.freeze({...request}),work,earlyReturnMode);
}

async function recoverPartial({request,work,session,rows,reports,pin,remote,mount,trust,guard,checkLiveHost,
    recovery,settings,memoryRoot,localRoot,remoteRoot,journalRoot,reviewStore,leaseExpiresAt,validateDeploymentHostJournal,active}) {
  const {deploymentId,releaseId,targetCommit,phase,maintenanceSha256,sessionPath} = request;
  required(session.maintenanceImages.planSha256 === maintenanceSha256 && session.deploymentId === 'deploy-'+releaseId &&
    isDeepStrictEqual(work.snapshot().rows,rows) && digest(maintenanceSha256));
  const installed = verifiedInstallationFiles(session,reports,rows,true,true);
  const empty = dir => {
    const st = fs.lstatSync(dir,{bigint:true});
    required(st.isDirectory() && st.uid === (dir === remoteRoot ? BigInt(mount.uid) : 0n) &&
      (st.mode & 0o7777n) === 0o700n && fs.realpathSync(dir) === dir && !fs.readdirSync(dir).length);
    return [st.dev,st.ino,st.ctimeNs];
  };
  const roots = [localRoot,remoteRoot,journalRoot];
  const rootPins = roots.map(empty);
  const slot = empty(registrySource);
  let removed = false, approval, review;
  const check = () => {
    required(checkLiveHost() === true && !fs.readdirSync(reports).some(name =>
      name.startsWith('biometric-registry.prepared.json') || name.startsWith('protected-configuration.current.json')) &&
      isDeepStrictEqual(roots.map(empty),rootPins) &&
      (removed ? !fs.lstatSync(registrySource,{throwIfNoEntry:false}) : isDeepStrictEqual(empty(registrySource),slot)) &&
      (!approval || approval.expiresAt > Date.now()+30000));
    return true;
  };
  const current = async () => {
    check();
    await guard();
    const snapshot = work.snapshot();
    required(isDeepStrictEqual(snapshot.rows.slice(0,rows.length),rows) &&
      isDeepStrictEqual(await validateDeploymentHostJournal(active),snapshot.rows));
    return check();
  };
  const retain = async () => {
    await current();
    if (approval) required(isDeepStrictEqual(await review.read('early-return'),approval));
    return current();
  };
  const ready = await inspectPartialReplacement({session,sessionPath,rows,pin,remote,mount,trust,guard:retain,
    checkLiveHost:check,recovery,settings,memoryRoot,owner:earlyReturnMode});
  required(ready && digest(ready.stageOperationId));
  const {prior,inventory,transition,stageOperationId} = ready;
  const challenge = {command:request.command,action:'return',deploymentId,releaseId,targetCommit,phase,
    leaseExpiresAt,heartbeat:rows.at(-1).hash,databaseOid:pin.databaseOid,systemIdentifier:pin.systemIdentifier,
    maintenanceSha256,inventorySha256:prior.inventorySha256,workerReference:prior.reference,
    definitionSha256:prior.definitionSha256,recoveryReference:null,generation:0,journalAnchor:null,
    facts:prior.facts,images:[...new Set(inventory.carriers.map(c=>c.image))].sort(),
    stageDecisionSha256:prior.decision,stageOperationId};
  review = independentRegistryReview({trust,store:reviewStore,local:memoryRoot,remote,guard:current,challenge});
  await review.request('early-return',{});
  await requestIndependentReview(review,request.command,'early-return');
  approval = await review.read('early-return');
  required(isDeepStrictEqual(approval.rollback,challenge) && approval.encryptedBackup === prior.reference &&
    Number.isSafeInteger(approval.validFrom) && approval.validFrom >= Date.parse(rows.at(-1).at) &&
    approval.validFrom <= Date.now() && approval.expiresAt > Date.now()+30000);
  await retain();
  await transition.recheck();
  required(isDeepStrictEqual(verifiedInstallationFiles(session,reports,rows,true,true),installed));
  await work.restore({transition,inventory,prior,checkLiveHost:check});
  await transition.recheck();
  await retain();
  required(isDeepStrictEqual(verifiedInstallationFiles(session,reports,rows,true,true),installed));
  // rmdir is deliberately nonrecursive. Enrollment files or a changed
  // directory block the operation even after the readers were recreated.
  check();
  fs.rmdirSync(registrySource);
  removed = true;
  const parent = fs.openSync(path.dirname(registrySource),fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  await retain();
  return readerCensus();
}

const returnMode = Symbol();

export async function restoreEnrolledCarriers(request, work) {
  const runner = fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url));
  required(request.command === 'enrolled-rollback-carriers' && request.action === 'return' &&
    isDeepStrictEqual(process.execArgv, ['--input-type=module']) &&
    isDeepStrictEqual(process.argv.slice(1),[runner,request.command,repository,request.sessionPath,
      request.deploymentId,request.releaseId,request.targetCommit,request.phase,request.maintenanceSha256]));
  return withHost(Object.freeze({...request}),work,returnMode);
}

async function returnScope({request,session,rows,reports,pin,active,guard,mounted,settings,validateDeploymentHostJournal,
    remote,mount,remoteRoot,memoryRoot,localRoot,registry,recovery,trust,sessionPath,state,journalFile,journalAnchor,
    checkLiveHost,reviewStore,leaseExpiresAt,work}) {
  const {deploymentId,releaseId,targetCommit,phase,maintenanceSha256} = request;
  const {readEnrolledReturn,candidateBrowsers} = await import('./erp-enrolled-return.mjs');
  const {workerStageLocator} = await import('./erp-worker-recovery-index.mjs');
  const {readReleaseWorkerHistory} = await import('./erp-release-worker-history.mjs');
  const {bindLegacyTransition} = await import('./biometric-legacy-transition.mjs');
  const {observeLegacyNames} = await import('./biometric-legacy-name-check.mjs');
  const original = work.snapshot();
  required(isDeepStrictEqual(original.rows,rows) && session.maintenanceImages.planSha256 === maintenanceSha256 &&
    session.deploymentId === 'deploy-'+releaseId && digest(journalAnchor));
  const installed = verifiedInstallationFiles(session,reports,rows,true,true);
  const manifest = {format:'sabalan-biometric-recovery-handoff/v1',maintenanceSha256};
  for (const [role,file] of Object.entries(installationExecutors)) {
    required(file !== null && digest(installed.get(file)), 'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
    manifest[role] = installed.get(file);
  }
  const inventoryRows = rows.filter(row=>row.event === inventoryEvent);
  required(inventoryRows.length === 1);
  const locator = workerStageLocator(inventoryRows[0].details.inventorySha256);
  async function assertOwnership() {
    await guard();
    locator.recheck();
    const snapshot = work.snapshot();
    required(isDeepStrictEqual(snapshot.rows.slice(0,rows.length),rows) &&
      isDeepStrictEqual(await validateDeploymentHostJournal(active),snapshot.rows));
    await guard();
    return true;
  }
  const context = {session,rows,reports,pin,assertOwnership};
  async function readHost(historical) {
    await assertOwnership();
    const base = registry.parseRegistryBase(settings.composeBase());
    const staged = signedStageHistory({mode:inspectInstall,...historical,sessionPath,pin,remote,mount,trust})();
    return {initial:{staged},base,trust,localRoot,remoteRoot,sessionPath,pointer:state.inspectGenerationOne(),
      current:state.current(),record:privateDocument(path.join(reports,'biometric-registry.prepared.json'),0o400,1024),
      journal:await validateDeploymentHostJournal(journalFile),
      journalBytes:readPinnedContent(journalFile,undefined,{maximum:65536}),
      reportNames:fs.readdirSync(reports),files:fs.readdirSync(registrySource),
      entries:registry.readRegistry(registrySource,base,true)};
  }
  const cut = await readEnrolledReturn({context,stopSha256:request.stopSha256,
    readBrowsers:()=>candidateBrowsers(execute),readHost,readerClosure,installationRollbackPin,
    readPrivateClaim(file,mode,maximum) {
      required(mode===0o600 && maximum===16384 && (fs.lstatSync(file).mode & 0o7777)===mode);
      return readPinnedContent(file,undefined,{maximum});
    },
    installationHistory,pointerEvidence,readerCensus,requireNeverStartedReader,preservedReaderMounts,
    checkCreatedIdentity,registry,read:installationHistoryReader(remote,mount),
    readInstallation:installationHistoryReader(remoteRoot,mount),verifier:admissionHistoryVerifier(),
    workerReference:locator.reference,async readAcknowledgements(options) {
      if (options.identity) return readReleaseWorkerHistory(options);
      required(!fs.readdirSync(reports).some(name=>name.startsWith('release-worker-'+deploymentId+'-')));
      return null;
    }});
  required(cut.stopSha256===request.stopSha256 && cut.staged.recoveryHandoff === sha(JSON.stringify(manifest)) &&
    cut.recoveryReference === state.current().recoveryReference && await cut.recheck() === true);
  const first = readerCensus();
  const worker = first.find(row=>row.Id === cut.stagedIds[0]);
  const images = [...new Set(first.map(row=>row.Image))].sort();
  const challenge = {command:request.command,action:request.action,deploymentId,releaseId,targetCommit,phase,
    leaseExpiresAt,heartbeat:rows.at(-1).hash,databaseOid:pin.databaseOid,systemIdentifier:pin.systemIdentifier,
    maintenanceSha256,inventorySha256:cut.inventorySha256,workerReference:cut.workerReference,
    definitionSha256:cut.definitionSha256,recoveryReference:cut.recoveryReference,generation:1,journalAnchor,
    stagedIds:cut.stagedIds,images,stageDecisionSha256:cut.decisionSha256,stageOperationId:cut.staged.operationId,
    ...(cut.stopSha256 ? {stopSha256:cut.stopSha256} : {}),
    ...(cut.prior?.closedPair ? {closedPairSha256:sha(JSON.stringify(cut.prior.closedPair))} : {})};
  const review = independentRegistryReview({trust,store:reviewStore,local:memoryRoot,remote,
    guard:assertOwnership,challenge});
  await review.request('enrolled-return',{});
  await requestIndependentReview(review,request.command,'enrolled-return');
  const proof = await review.read('enrolled-return');
  required(isDeepStrictEqual(proof.rollback,challenge) && proof.encryptedBackup === cut.workerReference &&
    Number.isSafeInteger(proof.validFrom) && proof.validFrom >= Date.parse(rows.at(-1).at) &&
    proof.validFrom <= Date.now() && proof.expiresAt > Date.now()+30000 &&
    proof.independentAdmission !== cut.gateDecisionSha256);
  const deadline = proof.expiresAt;
  const decision = sha(JSON.stringify(proof));
  const check = () => {
    required(checkLiveHost() === true && Date.now()+30000 < deadline);
    work.snapshot();
    locator.recheck();
    return true;
  };
  const retain = async () => {
    check();
    required(isDeepStrictEqual(await review.read('enrolled-return'),proof));
    await assertOwnership();
    check();
    return true;
  };
  if(cut.stopSha256!==undefined) {
    required(!cut.prior && digest(review.operationId) && digest(cut.stopSha256) && ['RELEASE_STARTED','GATES_PASSED'].includes(phase));
    await mounted();
    required(await retain()===true && await cut.recheck()===true &&
      isDeepStrictEqual(verifiedInstallationFiles(session,reports,rows,true,true),installed) && check());
    return Object.freeze({format:'sabalan-candidate-stop-approval/v1',stopSha256:cut.stopSha256,
      operationId:review.operationId,decisionSha256:decision,expiresAt:deadline});
  }
  const {inventory,prior} = cut;
  const storage = recovery.workerRecoveryStorage({
    localRoot:'/var/lib/sabalanerp/erp-worker-recovery',remoteRoot:path.join(remote,'erp-worker-recovery'),
    memoryRoot,localKey:settings.checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
    remotePublicKey:settings.checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY')},retain);
  const owner = Object.freeze({inventory,guard:retain,returnSession:session,
    ...(cut.prior.closedPair ? {closedPair:cut.prior.closedPair} : {}),
    replacement:worker.Id === cut.enrollment.enrolledId ? undefined : {id:worker.Id,image:worker.Image},
    storage:Object.freeze({open:storage.open.bind(storage)}),
    async readVerifiedDefinitionPin() {
      required(await cut.recheckArchive() === true);
      return {inventorySha256:cut.inventorySha256,definitionSha256:cut.definitionSha256};
    }});
  const transition = await bindLegacyTransition({context:owner,prior,session,reports,pin,
    recheck:cut.recheck,execute,checkLiveHost:check,verifyRollbackInput,verifyStagingInput},first,readerCensus);
  const names = await observeLegacyNames(transition.plan,inventory,transition.recheck);
  required(names.length === 2 && names.every(item=>item.occupied && !item.previousIdPresent) &&
    isDeepStrictEqual(transition.plan.readers.map(row=>row.observedId),cut.stagedIds));
  await mounted();
  await retain();
  required(isDeepStrictEqual(verifiedInstallationFiles(session,reports,rows,true,true),installed));
  await transition.recheck();
  await work.restore({transition,session,cut,decision,expires:deadline,checkLiveHost:check});
  await transition.recheck();
  await retain();
  await mounted();
  required(isDeepStrictEqual(verifiedInstallationFiles(session,reports,rows,true,true),installed));
  return readerCensus();
}


async function withHost(request, work, mode) {
  const returning = mode === returnMode;
  const registering = mode === pc03Lease;
  const replacing = mode === releaseStage;
  const rendering = mode === releaseRender || replacing;
  const repairing = mode === reconcilePointer;
  const inspecting = mode === inspectInstall || repairing;
  const restoring = mode === earlyReturnMode;
  const early = mode === inspectEarly || restoring;
  const installing = mode === firstInstall || inspecting || early;
  const compose = mode === true;
  const lifecycle = {linked: false, sealed: false};
  if (returning || installing || registering) {
    required(!activeInstallationCheck, 'BIOMETRIC_INSTALLATION_BUSY');
    activeInstallationCheck = true;
  }
  let live = true;
  let runtime;
  try {
    required(process.platform === 'linux' && process.geteuid() === 0 && request.repository === repository);
    const trust = admissionTrust();
    const recovery = bundle('biometricRegistryRecovery');
    const lock = recovery.biometricHostIdentity();
    const registry = bundle('biometricWorkstationRegistry');
    const { validateDeploymentHostJournal } = bundle('deploymentHostJournal');
    const { FilesystemRemoteCheckpointStore } = bundle('deploymentCheckpointStorage');
    const settings = deploymentSettings();
    const { reports, remote, backupHost, checkpointStorage } = settings;
    const {command, phase, deploymentId, releaseId, targetCommit, action, sessionPath} = request;
    const enrolling = mode === false && command === 'verify-enrollment' &&
      action === 'checkpoint' && phase === 'GATES_PASSED';
    required(sessionPath === path.join(reports, 'active-deployment-session.json') &&
      (restoring ? command === 'early-rollback-carriers' && action === 'return' && phase === 'MUTATION_STARTED' :
      returning ? command === 'enrolled-rollback-carriers' && action === 'return' &&
        ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(phase) :
      registering ? command === 'register-pc03' && action === 'add' && phase === 'LEASE_ACQUIRED' :
        rendering ? command === (replacing ? 'release-worker-stage' : 'release-worker-render') && action === 'verify' && phase === 'RELEASE_STARTED' :
        early ? command === 'inspect-early-installation' && action === 'verify' &&
          ['REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED'].includes(phase) :
        repairing ? command === 'reconcile-installation-pointer' && action === 'reconcile' && phase === 'MUTATION_STARTED' :
        inspecting ? command === 'inspect-installation' && action === 'verify' && phase === 'MUTATION_STARTED' :
        installing ? command === 'initialize' && action === 'initialize' && phase === 'MUTATION_STARTED' :
        compose ? ['config','hash','create','rollback'].includes(request.composeAction) && action === 'verify' &&
        ['verify','unchanged'].includes(command) :
        enrolling || ['record','verify','unchanged'].includes(command) && ['checkpoint','verify'].includes(action)));
    const session = privateDocument(sessionPath, 0o600, 1024 ** 2);
    required(session.bootstrap === false && digest(session.leaseToken) &&
      ['deploymentId','releaseId','targetCommit','phase'].every(k => session[k] === request[k]));
    const active = path.join(reports, 'active-deployment.jsonl');
    const state = configurationState(reports);
    // Neither deployment verification nor Compose may replace an enrolled
    // member or its pointer, even with byte-identical content.
    const enrolledFiles = () => [
      path.join(reports, 'protected-configuration.current.json'),
      path.join(registrySource, 'workstations.json'),
    ].map(file => {
      const stat = fs.lstatSync(file, {bigint: true});
      required(stat.isFile() && stat.nlink === 1n);
      return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size];
    });
    if (registering) required(session.purpose === 'biometric-pc03' && deploymentId !== 'deploy-' + releaseId &&
      /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
    const identities = installing || registering ? null : enrolledFiles();
    const inspected = mode === inspectInstall || returning || rendering || enrolling ? state.inspectGenerationOne() : null;
    const current = inspected?.value ?? state.current();
    if (repairing) required(current === null);
    let committed;
    required(returning || rendering || enrolling ? inspected?.pending === null && current?.generation === 1 :
      inspecting ? current === null || current.generation === 1 : installing ? current === null : current && ((compose && phase === 'RELEASE_STARTED') || ['SERVICES_DRAINED','ROLLBACK_STARTED','LEASE_ACQUIRED','MAINTENANCE_REQUESTED',
      'TRAFFIC_BLOCKED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED','GATES_PASSED'].includes(phase)));
    readPinnedContent(active, undefined, {maximum: 16 * 1024 ** 2});
    const rows = await validateDeploymentHostJournal(active);
    const heartbeat = rows.at(-1);
    const replaying = rows.some(row => row.event.startsWith('biometric-legacy-'));
    if (replaying) required(mode === inspectEarly && phase === 'MUTATION_STARTED' && current === null);
    const leaseExpiresAt = Date.parse(heartbeat?.details?.leaseExpiresAt);
    required(rows[0]?.event === 'deployment-prepared' && (installing || returning || rendering || enrolling ?
      !Object.hasOwn(rows[0].details, 'protectedConfigurationRequired') && !Object.hasOwn(rows[0].details, 'protectedConfiguration') :
      rows[0].details?.protectedConfigurationRequired === true) &&
      rows.every(row => row.deploymentId === deploymentId) && heartbeat.event === 'lease-heartbeat' &&
      heartbeat.phase === phase && leaseExpiresAt > Date.now() + 30000);
    const pin = databaseIdentity();
    const store = activeStore(pin, session, registering);
    required((await store.findActive()).leaseExpiresAt.getTime() === leaseExpiresAt);
    const journalRoot = path.join(reports, 'biometric-registry');
    const localRoot = '/var/lib/sabalanerp/biometric-checkpoints';
    const memoryRoot = '/run/sabalan-biometric-recovery';
    const remoteRoot = path.join(remote, 'biometric-registry');
    const journalFile = path.join(journalRoot, 'biometric-registry.jsonl');
    const mounted = () => assertProtectedErpRemoteMount(remote, backupHost, false);
    await mounted();
    const mount = fs.statSync(remote);
    const mountDev = mount.dev;
    required((mount.mode & 0o7777) === 0o700);
    for (const dir of [journalRoot, localRoot, memoryRoot, remoteRoot]) {
      const st = fs.lstatSync(dir, {throwIfNoEntry: false});
      if (early && !st && dir !== memoryRoot) continue;
      required(st.uid === (dir === remoteRoot ? mount.uid : 0) && st.isDirectory() && (st.mode & 0o7777) === 0o700 && fs.realpathSync(dir) === dir);
    }
    required((early || (fs.statSync(remoteRoot).dev === mountDev && fs.statSync(localRoot).dev !== mountDev)) &&
      fs.statfsSync(memoryRoot).type === 0x01021994);
    const journalStat = fs.lstatSync(journalFile, {throwIfNoEntry: false});
    if (journalStat) required(mode !== firstInstall && journalStat.isFile() && journalStat.nlink === 1 &&
      journalStat.uid === 0 && (journalStat.mode & 0o7777) === 0o600 && fs.realpathSync(journalFile) === journalFile);
    else required(mode === firstInstall || early);
    const journalAnchor = !journalStat ? null : (await validateDeploymentHostJournal(journalFile)).at(-1)?.hash;
    required(!journalStat || digest(journalAnchor));
    const actor = session.owner;
    required(typeof actor === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(actor));
    const checkLiveHost = () => {
      required(live && recovery.biometricHostIdentity() === lock && leaseExpiresAt > Date.now() + 30000 &&
        fs.statSync(early ? remote : remoteRoot).dev === mountDev &&
        (inspected ? isDeepStrictEqual(state.inspectGenerationOne(), inspected) :
          isDeepStrictEqual(state.current(), current) || ((installing || registering) && committed && isDeepStrictEqual(state.current(), committed))) &&
        isDeepStrictEqual(privateDocument(sessionPath, 0o600, 1024 ** 2), session));
      settings.check();
      trust.current();
      return true;
    };
    const guard = async () => {
      if (mode === firstInstall) await installationGate.getStore().assertOwnership();
      checkLiveHost();
      const observed = await store.findActive();
      required(observed.leaseExpiresAt.getTime() === leaseExpiresAt);
      if (enrolling || registering) required(isDeepStrictEqual(await validateDeploymentHostJournal(active), rows));
      if (!installing && !registering) required(isDeepStrictEqual(state.current(), current) &&
        isDeepStrictEqual(enrolledFiles(), identities));
      return true;
    };
    await guard();
    if (restoring) {
      required(!replaying && !journalStat && current === null);
      return await recoverPartial({request,work,session,rows,reports,pin,remote,mount,trust,guard,checkLiveHost,
        recovery,settings,memoryRoot,localRoot,remoteRoot,journalRoot,leaseExpiresAt,validateDeploymentHostJournal,active,
        reviewStore:new FilesystemRemoteCheckpointStore(remote,{maxTransientUploadRetries:0})});
    }
    if (mode === inspectEarly && phase === 'MUTATION_STARTED' && !journalStat && current === null) {
      const guardPartial = async () => {
        await guard();
        await mounted();
        required(isDeepStrictEqual(await validateDeploymentHostJournal(active),rows) &&
          !fs.lstatSync(journalFile,{throwIfNoEntry:false}) &&
          !fs.lstatSync(path.join(reports,'biometric-registry.prepared.json'),{throwIfNoEntry:false}));
      };
      await inspectPartialReplacement({session,sessionPath,rows,pin,remote,mount,trust,guard:guardPartial,checkLiveHost,
        recovery,settings,memoryRoot});
    }
    required(!replaying, 'ERP_LEGACY_JOURNAL_HOLD');
    if (returning) return await returnScope({request,session,rows,reports,pin,active,guard,mounted,settings,
      validateDeploymentHostJournal,remote,mount,remoteRoot,memoryRoot,localRoot,registry,recovery,trust,sessionPath,
      state,journalFile,journalAnchor,checkLiveHost,reviewStore:new FilesystemRemoteCheckpointStore(remote,
        {maxTransientUploadRetries:0}),leaseExpiresAt,work});
    if (rendering) {
      const {readEnrollment} = await import('./erp-release-enrollment-history.mjs');
      const {performance, ...enrollment} = replacing ? work.input : work;
      const assertOwnership = async () => {
        await guard();
        required(isDeepStrictEqual(await validateDeploymentHostJournal(active), rows));
        return true;
      };
      const context = {session, rows, reports, settings, pin, assertOwnership, readPerformance:() => performance};
      const observe = async (historical, archived) => {
        await assertOwnership();
        const options = {mode:inspectInstall, ...historical, sessionPath, pin, remote, mount, trust};
        const base = registry.parseRegistryBase(settings.composeBase());
        let initial;
        if (archived) {
          const {archivedEnrollmentReaders} = await import('./erp-enrollment-archived-readers.mjs');
          const staged = signedStageHistory(options)();
          const operation = historical.rows.at(-1).details.operationId;
          required(digest(operation));
          const read = installationHistoryReader(remoteRoot, mount);
          const raw = read(operation + '-installation.json');
          const decision = admissionHistoryVerifier().verify(JSON.parse(read(operation + '-installation.signed')));
          initial = {staged, ...archivedEnrollmentReaders({rows:historical.rows, enrollment, staged, raw, decision})};
        } else {
          initial = inspectionInventory(options)();
          required(isDeepStrictEqual(base, registry.parseRegistryBase(initial.baseJson)));
          verifyBiometricFleet(registry, base, initial.expectedIds, initial.rows);
        }
        return {initial, base, trust, localRoot, remoteRoot, sessionPath,
          pointer:state.inspectGenerationOne(), current:state.current(),
          record:privateDocument(path.join(reports, 'biometric-registry.prepared.json'), 0o400, 1024),
          journal:await validateDeploymentHostJournal(journalFile),
          journalBytes:readPinnedContent(journalFile, undefined, {maximum:65536}),
          reportNames:fs.readdirSync(reports), files:fs.readdirSync(registrySource),
          entries:registry.readRegistry(registrySource, base, true)};
      };
      const history = () => readEnrollment({context, enrollment, readHost:h => observe(h, false), readerClosure,
        installationRollbackPin, installationHistory, pointerEvidence});
      if (replacing) {
        const liveEnrollment = await history();
        const {staged} = liveEnrollment;
        const {readArchivedEnrollment} = await import('./erp-release-enrollment-history.mjs');
        const assertArchive = async () => {
          const archived = await readArchivedEnrollment({context, enrollment, readHost:h => observe(h, true),
            readerClosure, installationRollbackPin, installationHistory, pointerEvidence});
          required(isDeepStrictEqual(archived, liveEnrollment));
        };
        await assertArchive();
        const assertReplacement = async () => {
          work.check();
          await assertOwnership();
          // The historical digest binds the installed executors, never a
          // substitute for the live owner or its independent recovery gate.
          const installed = verifiedInstallationFiles(session, reports, rows, true, true);
          const manifest = {format:'sabalan-biometric-recovery-handoff/v1',
            maintenanceSha256:session.maintenanceImages.planSha256};
          for (const [role, file] of Object.entries(installationExecutors)) {
            required(file !== null && digest(installed.get(file)), 'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
            manifest[role] = installed.get(file);
          }
          required(sha(JSON.stringify(manifest)) === staged.recoveryHandoff);
          work.check();
          return assertOwnership();
        };
        return await stageReleaseWorker(context, enrollment, history, work.expectedHash,
          assertReplacement, work.acknowledge, assertArchive);
      }
      let rendered;
      await withReleaseStaging(context, enrollment, history, async (body, identity) => {
        required(!rendered && Buffer.isBuffer(body) && identity.service === 'backend' &&
          identity.image === session.controlImage && digest(identity.configHash));
        rendered = identity.configHash;
      });
      await assertOwnership();
      required(digest(rendered));
      return rendered;
    }
    // Only the live first-install owner may consume never-started readers.
    // The two observation commands authenticate staging history separately.
    const observeReaders = (mode === inspectInstall || mode === inspectEarly) && phase === 'MUTATION_STARTED'
      ? inspectionInventory({mode, session, sessionPath, rows, pin, remote, mount, trust}) : inventory;
    const initial = mode === firstInstall ? await installationGate.getStore().checkStagedFleet() : observeReaders();
    const base = registry.parseRegistryBase(initial.baseJson);
    required(initial.rows.every(row => /^sha256:[a-f0-9]{64}$/.test(row.Image)));
    if (!early) verifyBiometricFleet(registry, base, initial.expectedIds, initial.rows);
    const images = [...new Set(initial.rows.map(row => row.Image))].sort();
    await guard();
    if (registering) return await pc03Scope({session, rows, current, journalAnchor, journalRoot, localRoot,
      reviewStore:new FilesystemRemoteCheckpointStore(remoteRoot, {maxTransientUploadRetries:0}),
      remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery, store, actor,
      initial, base, images, pin, leaseExpiresAt, validateDeploymentHostJournal, journalFile, work, settings, state,
      allowCommit:next => { committed = next; }});
    if (installing) {
      required(isDeepStrictEqual(registry.parseRegistryBase(settings.composeBase()), base));
      if (early) return await earlyInterruption({observeReaders, session, rows, reports, active, validateDeploymentHostJournal,
        journalRoot, journalFile, journalAnchor, localRoot, remoteRoot, memoryRoot, remote, mount, trust,
        guard, mounted, registry, initial, base, images, pin, leaseExpiresAt,
        reviewStore: new FilesystemRemoteCheckpointStore(remote, {maxTransientUploadRetries: 0})});
      return await installationScope({observeReaders, inspecting, repairing, inspected, lifecycle, approvalSha256: request.approvalSha256,
        journalAnchor, session, rows, reports, active, validateDeploymentHostJournal, state, journalFile,
        journalRoot, localRoot, remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery,
        store, initial, base, images, pin, leaseExpiresAt, work, allowCommit: next => { committed = next; },
        reviewStore: new FilesystemRemoteCheckpointStore(remoteRoot, {maxTransientUploadRetries: 0})});
    }
    if (compose) {
      const effectiveBaseJson = settings.composeBase();
      required(isDeepStrictEqual(registry.parseRegistryBase(effectiveBaseJson), base));
      return await composeScope({effectiveBaseJson, request, session, rows, current, journalAnchor, journalRoot, localRoot,
        reviewStore: new FilesystemRemoteCheckpointStore(remoteRoot, {maxTransientUploadRetries: 0}),
        remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery, store, actor,
        initial, base, images, pin, leaseExpiresAt, validateDeploymentHostJournal, active, journalFile, work});
    }
    let checkEnrolled, enrollmentPrefix;
    if (enrolling) {
      const journal = await validateDeploymentHostJournal(journalFile);
      enrollmentPrefix = journal;
      const {receipt, inventory} = generationOneBoundary({rows, registry:journal, current});
      const record = privateDocument(path.join(reports, 'biometric-registry.prepared.json'), 0o400, 1024);
      required(journal[0].details.actor === actor && journal[3].hash === journalAnchor &&
        record.journalAnchor === journal[2].hash);
      // Historical prefix only. The live guard stays bound to GATES_PASSED.
      const historical = {rows:rows.slice(0, receipt.sequence), session:{...session, phase:receipt.phase}};
      enrolledCut({...historical, pointer:inspected, current, record, journalAnchor});
      const stage = signedStageHistory({...historical, mode:inspectInstall, sessionPath, pin, remote, mount, trust});
      const staged = stage();
      const installed = verifiedInstallationFiles(session, reports, rows, true, true);
      const manifest = {format:'sabalan-biometric-recovery-handoff/v1',
        maintenanceSha256:session.maintenanceImages.planSha256};
      for (const [role, file] of Object.entries(installationExecutors)) {
        required(file !== null && digest(installed.get(file)), 'BIOMETRIC_INSTALLATION_RECOVERY_UNAVAILABLE');
        manifest[role] = installed.get(file);
      }
      required(sha(JSON.stringify(manifest)) === staged.recoveryHandoff);
      checkEnrolled = observed => {
        required(isDeepStrictEqual(stage(), staged) &&
          isDeepStrictEqual(registry.parseRegistryBase(settings.composeBase()), base) &&
          isDeepStrictEqual(registry.readRegistry(registrySource, base, true), {}));
        verifyEnrollmentFleet({inventory, session, initial:observed});
        for (const row of observed.rows) verifyRunningBind(row);
      };
      checkEnrolled(initial);
      await guard();
    }
    const review = independentRegistryReview({trust, store: new FilesystemRemoteCheckpointStore(remoteRoot),
      local: localRoot, remote: remoteRoot, guard, challenge: {
        command, action, deploymentId, releaseId, targetCommit, phase, ...current, leaseExpiresAt,
        heartbeat: heartbeat.hash, journalAnchor, images, containers: initial.expectedIds,
        databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier,
      }});
    await review.request('carrier', {});
    if (enrolling) await requestIndependentReview(review,'verify-enrollment','carrier');
    const carrier = await review.read('carrier');
    const inspectFleet = async () => {
      await guard();
      const observed = inventory();
      required(isDeepStrictEqual(initial.expectedIds, observed.expectedIds) &&
        observed.rows.every((row, i) => row.Image === initial.rows[i].Image));
      verifyBiometricFleet(registry, base, initial.expectedIds, observed.rows);
      if (enrolling) checkEnrolled(observed);
      return {expectedIds: [...initial.expectedIds], rows: observed.rows};
    };
    let requested, sealed;
    async function readVerifiedDeploymentProof() {
      required(requested);
      const proof = await review.read('deployment');
      required(isDeepStrictEqual(proof.deployment, requested));
      return proof;
    }
    async function sealBiometricEvidence(evidence) {
      await guard();
      const entries = await validateDeploymentHostJournal(journalFile);
      const last = entries.at(-1);
      required(last?.event === 'completed' && last.deploymentId === deploymentId &&
        last.details?.operationId === review.operationId && last.details.action === action &&
        last.details.releaseId === releaseId && last.details.actor === actor &&
        last.details.previous === current.recoveryReference &&
        (action === 'verify' ? last.details.reference === current.recoveryReference :
          digest(last.details.reference) && last.details.reference !== current.recoveryReference) &&
        isDeepStrictEqual(evidence, {...current, journalAnchor: last.hash}));
      if (sealed) required(isDeepStrictEqual(evidence, sealed));
      else {
        await mounted();
        await review.seal(evidence);
        sealed = structuredClone(evidence);
      }
      return true;
    }
    runtime = Object.freeze({
      command, reports, actor, deploymentId, releaseId, operationId: review.operationId,
      baseJson: initial.baseJson, registry, recovery, store, checkpointStorage, validateDeploymentHostJournal,
      assertOwnership: guard, inspectFleet, sealBiometricEvidence,
      async verifiedStorage() {
        await guard();
        await mounted();
        return {journalRoot, localRoot, remoteRoot, memoryRoot, journalAnchor};
      },
      readVerifiedCarrierProof: () => review.read('carrier'),
      async requestDeploymentReview(binding) {
        required(command !== 'unchanged' && !requested && digest(binding.checkpointReference) &&
          isDeepStrictEqual(binding, {deploymentId, releaseId, targetCommit, phase,
            checkpointReference: binding.checkpointReference, ...current}));
        requested = structuredClone(binding);
        await review.request('deployment', {deployment: requested});
        if (enrolling) await requestIndependentReview(review,'verify-enrollment','deployment');
      },
      readVerifiedDeploymentProof,
    });
    liveOwners.add(runtime);
    const result = await work(runtime);
    await guard();
    const final = await validateDeploymentHostJournal(active);
    if (command === 'record') {
      const row = final.at(-1);
      const proof = await readVerifiedDeploymentProof();
      required(isDeepStrictEqual(final.slice(0, -1), rows) && row.event === 'protected-configuration-verified' &&
        row.deploymentId === deploymentId && row.phase === phase && row.details?.format === 'sabalan-protected-configuration/v1' &&
        row.details.releaseId === releaseId && row.details.targetCommit === targetCommit &&
        row.details.checkpointReference === requested.checkpointReference && row.details.generation === current.generation &&
        row.details.recoveryReference === current.recoveryReference &&
        ['encryptedBackup','independentReadback','restore','independentAdmission','expiresAt']
          .every(key => row.details[key] === proof[key]));
    } else required(isDeepStrictEqual(final, rows));
    await sealBiometricEvidence(result);
    await inspectFleet();
    required(isDeepStrictEqual(databaseIdentity(), pin) && isDeepStrictEqual(await review.read('carrier'), carrier));
    if (command !== 'unchanged') await readVerifiedDeploymentProof();
    if (enrolling) {
      await mounted();
      completedEnrollmentCheckpoint({registry:await validateDeploymentHostJournal(journalFile),
        prefix:enrollmentPrefix, session, evidence:result, operation:review.operationId,
        binding:requested, beat:heartbeat, now:Date.now()});
    }
    await guard();
    return result;
  } catch (error) {
    if (mode === inspectEarly && /^(?:BIOMETRIC_ENROLLMENT_(?:(WORKER|API)_(CENSUS_GAP|CREATED_PEER_EXITED)|PAIR_CREATED)|ERP_LEGACY_(?:INTENT_ONLY|RECREATED_(PARTIAL|STOPPED)))_HOLD$/.test(error?.message))
      throw error;
    if (lifecycle.linked) throw new Error(lifecycle.sealed ?
      'BIOMETRIC_POINTER_HANDOFF_HOLD' : 'BIOMETRIC_POINTER_EVIDENCE_HOLD');
    throw new Error('BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE');
  } finally {
    live = false;
    if (returning || installing || registering) activeInstallationCheck = false;
    if (runtime) liveOwners.delete(runtime);
  }
}

function composeTarget(request, session, rows, current) {
  const { phase, deploymentId, releaseId, targetCommit, command, composeAction } = request;
  const previous = session.rollbackReleaseSet?.backend;
  const original = rows[0].details.protectedConfiguration;
  const receipts = rows.filter(row => row.event === 'protected-configuration-verified');
  const rollback = phase === 'ROLLBACK_STARTED';
  const forward = phase === 'RELEASE_STARTED';
  const initial = phase === 'LEASE_ACQUIRED';
  const unchanged = command === 'unchanged';
  // Match composeUnderLease. A pre-mutation rollback restores the old backend
  // without claiming a post-mutation rollback receipt.
  required(unchanged === (!forward && !rollback));
  if (composeAction === 'hash') required(initial || forward);
  if (composeAction === 'create') required(forward);
  if (composeAction === 'rollback') required(rollback || unchanged);
  required(digest(original?.recoveryReference) && Number.isSafeInteger(original.generation) && original.generation > 0);
  if (unchanged) {
    required(['LEASE_ACQUIRED','MAINTENANCE_REQUESTED','TRAFFIC_BLOCKED','SERVICES_DRAINED',
      'LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED'].includes(phase) && receipts.length <= 1 &&
      !rows.some(row => ['MUTATION_STARTED','ROLLBACK_STARTED','TRAFFIC_OPENED'].includes(row.phase)));
  } else {
    required((rollback || forward) && receipts.length === (rollback ? 2 : 1) &&
      rows.filter(row => row.event === 'phase-transition').at(-1)?.phase === phase);
  }
  required(current.generation >= original.generation && (rollback || current.generation === original.generation) &&
    (current.generation === original.generation) === (current.recoveryReference === original.recoveryReference));
  for (const [i, row] of receipts.entries()) {
    const d = row.details, expected = i ? current : original;
    required(row.phase === (i ? 'ROLLBACK_STARTED' : 'SERVICES_DRAINED') &&
      d.format === 'sabalan-protected-configuration/v1' && d.releaseId === releaseId && d.targetCommit === targetCommit &&
      digest(d.checkpointReference) && d.checkpointReference === receipts[0].details.checkpointReference &&
      d.checkpointReference !== original.recoveryReference && d.checkpointReference !== current.recoveryReference &&
      d.generation === expected.generation && d.recoveryReference === expected.recoveryReference &&
      [d.encryptedBackup,d.independentReadback,d.restore,d.independentAdmission].every(digest));
  }
  const restoring = rollback || (unchanged && (!initial || composeAction === 'rollback' ||
    process.env.DEPLOYMENT_BACKEND_IMAGE === previous));
  const image = restoring ? previous : session.controlImage;
  required(/^sha256:[a-f0-9]{64}$/.test(image) && deploymentId === session.deploymentId &&
    process.env.DEPLOYMENT_BACKEND_IMAGE === image);
  return {image, direction: rollback ? 'rollback' : restoring ? 'unchanged' : 'release',
    checkpointReference: receipts[0]?.details.checkpointReference ?? null};
}

export function verifyRunningBind(row, empty = false) {
  if (!row.State.Running) return;
  const pid = row.State.Pid;
  required(Number.isSafeInteger(pid) && pid > 1);
  const proc = '/proc/' + pid;
  required(fs.readFileSync(proc + '/cgroup', 'utf8').includes(row.Id));
  const mounts = fs.readFileSync(proc + '/mountinfo', 'utf8').split('\n').map(line => line.split(' '))
    .filter(parts => parts[4] === registryTarget || parts[4]?.startsWith(registryTarget + '/'));
  required(mounts.length === 1 && mounts[0][4] === registryTarget && mounts[0][5].split(',').includes('ro'));
  for (const suffix of empty ? [''] : ['', '/workstations.json']) {
    const source = fs.lstatSync(registrySource + suffix, {bigint: true});
    const mounted = fs.lstatSync(proc + '/root' + registryTarget + suffix, {bigint: true});
    required(!source.isSymbolicLink() && source.dev === mounted.dev && source.ino === mounted.ino);
  }
}

// Request a fresh Compose decision for this heartbeat. Leave both journals
// unchanged and never reuse a checkpoint decision as permission to recreate.
async function composeScope({reviewStore, effectiveBaseJson, request, session, rows, current, journalAnchor, journalRoot, localRoot,
  remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery, store, actor,
  initial, base, images, pin, leaseExpiresAt, validateDeploymentHostJournal, active, journalFile, work}) {
  const {command, action, composeAction, phase, deploymentId, releaseId, targetCommit} = request;
  const {image, direction, checkpointReference} = composeTarget(request, session, rows, current);
  const [installed] = JSON.parse(execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
    'image','inspect',image]));
  required(installed?.Id === image && (direction !== 'release' ||
    installed.Config.Labels['io.sabalan.performance.source-commit'] === targetCommit));
  const binding = {command, action, composeAction, direction, deploymentId, releaseId, targetCommit, phase,
    checkpointReference, generation: current.generation, recoveryReference: current.recoveryReference,
    heartbeat: rows.at(-1).hash, leaseExpiresAt, journalAnchor, image,
    images: [...new Set([...images, image])].sort(), containers: initial.expectedIds,
    databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier};
  const guardCut = async () => {
    await guard();
    required(process.env.DEPLOYMENT_BACKEND_IMAGE === image &&
      isDeepStrictEqual(await validateDeploymentHostJournal(active), rows) &&
      (await validateDeploymentHostJournal(journalFile)).at(-1)?.hash === journalAnchor);
    return true;
  };
  const review = independentRegistryReview({trust, store: reviewStore, local: memoryRoot,
    remote: remoteRoot, guard: guardCut, challenge: binding});
  await review.request('compose', {});
  const proof = await review.read('compose');
  const assertOwnership = async () => {
    required(isDeepStrictEqual(await review.read('compose'), proof));
    return true;
  };
  await assertOwnership();
  const backend = row => row.Config.Labels['com.docker.compose.service'] === 'backend';
  const retained = fleet => fleet.rows.filter(row => !backend(row)).map(row => [row.Id, row.Image]);
  const prior = initial.rows.find(backend);
  const baseline = retained(initial);
  let finished = false;
  const inspectFleet = async () => {
    await assertOwnership();
    const observed = inventory();
    required(isDeepStrictEqual(retained(observed), baseline));
    const standalone = observed.rows.find(backend);
    if (finished && (composeAction === 'create' || composeAction === 'rollback')) {
      required(standalone.Id !== prior.Id && standalone.Image === image && standalone.State.Running === true &&
        standalone.State.Health?.Status === 'healthy');
    } else required(standalone.Id === prior.Id && standalone.Image === prior.Image);
    verifyBiometricFleet(registry, base, observed.expectedIds, observed.rows);
    for (const row of observed.rows) verifyRunningBind(row);
    return {expectedIds: observed.expectedIds, rows: observed.rows};
  };
  const adapter = await recovery.createBiometricRecoveryAdapter({
    actor, operationId: proof.operationId, releaseId, action: 'verify', baseJson: initial.baseJson,
    store, deploymentId, deploymentReleaseId: releaseId, leaseToken: session.leaseToken,
    journalRoot, localRoot, remoteRoot, memoryRoot, journalAnchor,
    localKey: checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
    remotePublicKey: checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY'),
    assertControllerOwnership: assertOwnership, assertFirstInstallation: async () => false,
    sealPreparation: async () => false,
  });
  required(adapter.generation === current.generation && adapter.recoveryReference === current.recoveryReference);
  const lease = Object.freeze({
    operationId: proof.operationId, releaseId, baseJson: initial.baseJson, recoveryReference: current.recoveryReference,
    openLocal: adapter.openLocal, openIndependent: adapter.openIndependent, assertOwnership: adapter.assertOwnership,
    currentBiometricReference: adapter.currentBiometricReference, inspectFleet,
    verifyBiometricAdmission: async () => { await assertOwnership(); return structuredClone(proof); },
  });
  const result = await work({lease, registry, image, effectiveBaseJson, finish: () => { finished = true; }});
  required(finished && isDeepStrictEqual(databaseIdentity(), pin));
  await mounted();
  await inspectFleet();
  await assertOwnership();
  return result;
}

// Only a dedicated, fenced maintenance cut may have an empty, already staged fleet.
async function installationScope({observeReaders, inspecting, repairing, inspected, lifecycle, approvalSha256, journalAnchor, session, rows, reports, active, validateDeploymentHostJournal, state, journalFile,
  journalRoot, localRoot, remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery,
  store, initial, base, images, pin, leaseExpiresAt, work, allowCommit, reviewStore}) {
  const {deploymentId, releaseId, targetCommit, phase, leaseToken, owner: actor} = session;
  const transitions = rows.filter(row => row.event === 'phase-transition');
  required(isDeepStrictEqual(transitions.slice(-5).map(row => row.phase), ['TRAFFIC_BLOCKED','SERVICES_DRAINED',
    'LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED']) &&
    !rows.some(row => ['ROLLBACK_STARTED','TRAFFIC_OPENED','RELEASE_STARTED'].includes(row.phase) ||
      row.event === 'protected-configuration-verified'));
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  const cut = cuts[0];
  required(cuts.length === 1 && cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    cut.sequence > transitions.at(-2).sequence && cut.sequence < transitions.at(-1).sequence &&
    cut.details.format === 'sabalan-biometric-installation/v1' && cut.details.releaseId === releaseId &&
    cut.details.targetCommit === targetCommit && digest(cut.details.legacyCheckpoint) &&
    digest(cut.details.rollbackInventory) && digest(cut.details.independentReadback));
  const preparation = path.join(reports, 'biometric-registry.prepared.json');
  const directory = fs.lstatSync(registrySource, {bigint: true});
  const absent = file => !fs.lstatSync(file, {throwIfNoEntry: false});
  const empty = () => {
    required(state.current() === null && fs.readdirSync(registrySource).length === 0);
    registry.readRegistry(registrySource, base);
  };
  const pristine = () => {
    empty();
    required(absent(preparation) && fs.readdirSync(journalRoot).length === 0 &&
      !fs.readdirSync(reports).some(name => /^(protected-configuration\.current|biometric-registry\.prepared)\.json\./.test(name)));
  };
  const guardCut = async () => {
    await guard();
    const now = fs.lstatSync(registrySource, {bigint: true});
    required(now.isDirectory() && now.dev === directory.dev && now.ino === directory.ino &&
      now.uid === 0n && (now.mode & 0o7777n) === 0o700n && fs.realpathSync(registrySource) === registrySource &&
      isDeepStrictEqual(await validateDeploymentHostJournal(active), rows));
    return true;
  };
  const inspectFleet = async () => {
    await guardCut();
    const observed = inspecting ? observeReaders() : await installationGate.getStore().checkStagedFleet();
    required(isDeepStrictEqual(observed.expectedIds, initial.expectedIds) &&
      observed.rows.every((row, i) => row.Image === initial.rows[i].Image));
    verifyBiometricFleet(registry, base, initial.expectedIds, observed.rows);
    const missing = absent(registrySource + '/workstations.json');
    for (const row of observed.rows) verifyRunningBind(row, missing);
    return observed;
  };
  if (!inspecting) {
    pristine();
    required([localRoot, remoteRoot].every(root => fs.readdirSync(root).length === 0));
  }
  await inspectFleet();
  const challenge = {command: 'initialize', action: 'initialize', deploymentId, releaseId, targetCommit, phase,
    generation: 0, recoveryReference: null, leaseExpiresAt, heartbeat: rows.at(-1).hash, journalAnchor: null,
    images, containers: initial.expectedIds, databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier,
    installation: cut.hash, closureSha256: readerClosure(rows, session)};
  if (inspecting) return inspectInterruption({challenge, cut, rows, guardCut, inspectFleet, preparation,
    repairing, inspected, lifecycle, approvalSha256, session, allowCommit, mounted, pin,
    journalAnchor, journalFile, validateDeploymentHostJournal, state, registry, recovery, store, actor, leaseToken,
    base, initial, reports, checkpointStorage, journalRoot, localRoot, remoteRoot, memoryRoot, trust, reviewStore});
  const review = independentRegistryReview({trust, store: reviewStore, local: localRoot, remote: remoteRoot,
    guard: guardCut, challenge});
  await review.request('installation', {});
  await requestIndependentReview(review, 'installation-initialize', 'installation');
  const approval = await review.read('installation');
  const baseline = sha(snapshot(base, {}));
  required(isDeepStrictEqual(installationGate.getStore()?.readerRecovery,
    {closureSha256: challenge.closureSha256, recoveryReadySha256: approval.recoveryReadySha256}) &&
    approval.installation === cut.hash && approval.encryptedBackup === cut.details.legacyCheckpoint &&
    approval.independentReadback === cut.details.independentReadback && approval.initialMemberSha256 === baseline);
  pristine();
  let sealed, completed;
  const assertOwnership = async () => {
    await review.read('installation');
    if (sealed) await review.read('initial');
    return true;
  };
  const checkJournal = async (record, final) => {
    const entries = await validateDeploymentHostJournal(journalFile);
    required(isDeepStrictEqual(entries.map(row => row.event), final ?
      ['started','stored','prepared','completed'] : ['started','stored','prepared']) &&
      entries.every((row, i) => row.deploymentId === deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
        row.details.action === 'initialize' && row.details.previous === null && row.details.actor === actor &&
        row.details.releaseId === releaseId && row.details.operationId === review.operationId &&
        (!i || row.details.reference === record.reference)) &&
      entries[1].details.phase === 'initial' && entries[2].hash === record.journalAnchor);
    return entries.at(-1).hash;
  };
  const owner = Object.freeze({actor, reports, deploymentId, releaseId, leaseToken, store, checkpointStorage,
    operationId: review.operationId, baseJson: initial.baseJson, assertOwnership, inspectFleet,
    async verifiedStorage() {
      await mounted();
      pristine();
      return {localRoot, remoteRoot, memoryRoot, journalRoot, journalAnchor: null};
    },
    async assertFirstInstallation() {
      await assertOwnership();
      if (!sealed) required(absent(preparation));
      else {
        required(isDeepStrictEqual(privateDocument(preparation, 0o400, 1024), sealed));
        await checkJournal(sealed, false);
        await inspectFleet();
        await assertOwnership();
      }
      empty();
      return true;
    },
    async pinPreparation(record) {
      required(!sealed && absent(preparation) && record.generation === 1 && record.previous === null &&
        record.reference !== cut.details.legacyCheckpoint);
      empty();
      await checkJournal(record, false);
      await review.request('initial', {preparation: record});
      await requestIndependentReview(review, 'installation-initialize', 'initial');
      const decision = await review.read('initial');
      required(decision.installation === cut.hash && isDeepStrictEqual(decision.preparation, record) &&
        decision.initialMemberSha256 === baseline && decision.encryptedBackup === record.reference);
      await checkJournal(record, false);
      empty();
      required(absent(preparation));
      sealed = structuredClone(record);
      return true;
    },
    async verifyPreparation(record, evidence) {
      required(sealed && isDeepStrictEqual(sealed, record) && evidence.generation === 1 &&
        evidence.recoveryReference === sealed.reference && await checkJournal(record, true) === evidence.journalAnchor);
      await inspectFleet();
      required(isDeepStrictEqual(registry.readRegistry(registrySource, base, true), {}));
      completed = {generation: 1, recoveryReference: sealed.reference};
      allowCommit(completed);
      return true;
    },
  });
  installers.add(owner);
  try {
    await installationGate.getStore().checkStagedFleet();
    const result = await work(owner, registry, recovery);
    required(completed && isDeepStrictEqual(state.current(), completed) &&
      await checkJournal(sealed, true) === result.journalAnchor && isDeepStrictEqual(databaseIdentity(), pin));
    await inspectFleet();
    await assertOwnership();
    const evidenceSha256 = await review.seal({installation: cut.hash, ...completed, journalAnchor: result.journalAnchor});
    await assertOwnership();
    required(isDeepStrictEqual(state.current(), completed) && await checkJournal(sealed, true) === result.journalAnchor &&
      isDeepStrictEqual(registry.readRegistry(registrySource, base, true), {}));
    const gate = installationGate.getStore();
    required(gate?.live && gate.ready && gate.started && !gate.initialSeal && digest(evidenceSha256));
    gate.initialSeal = structuredClone({challenge, baseline, sealed, evidenceSha256, localRoot, remoteRoot});
    return result;
  } finally { installers.delete(owner); }
}

// Inventory only the dedicated roots. A changed inode, hard-linked pending
// publication, unexpected file or incomplete journal stays on hold.
function earlyFiles(root, uid, device, independent) {
  const dir = fs.lstatSync(root, {throwIfNoEntry: false});
  if (!dir) return null;
  required(dir.isDirectory() && dir.uid === uid && (dir.mode & 0o7777) === 0o700 &&
    fs.realpathSync(root) === root && (dir.dev === device) === independent);
  const names = fs.readdirSync(root).sort();
  required(names.length <= 8);
  return names.map(name => {
    const archive = /^[a-f0-9]{64}\.sabrec(?:\.uploading)?$/.test(name);
    const pending = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.pending$/.test(name);
    required(archive || pending || /^[a-f0-9]{64}-(installation|initial)\.(json|signed)$/.test(name));
    const file = path.join(root, name);
    const fd = fs.openSync(file, fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY);
    try {
      const st = fs.fstatSync(fd, {bigint: true});
      const limit = archive || pending ? 600000 : 65536;
      required(st.isFile() && st.uid === BigInt(uid) && st.nlink === 1n && (st.mode & 0o7777n) === 0o600n &&
        st.size <= BigInt(limit) && fs.realpathSync(file) === file);
      const bytes = Buffer.alloc(limit + 1);
      const size = fs.readSync(fd, bytes);
      const after = fs.lstatSync(file, {bigint: true});
      required(BigInt(size) === st.size && after.dev === st.dev && after.ino === st.ino && after.ctimeNs === st.ctimeNs);
      const checksum = sha(bytes.subarray(0, size));
      if (name.endsWith('.sabrec')) required(size > 0 && name === checksum + '.sabrec');
      return {name, size, checksum};
    } finally { fs.closeSync(fd); }
  });
}

async function earlyInterruption({observeReaders, session, rows, reports, active, validateDeploymentHostJournal,
  journalRoot, journalFile, journalAnchor, localRoot, remoteRoot, memoryRoot, remote, mount, trust,
  guard, mounted, registry, initial, base, images, pin, leaseExpiresAt, reviewStore}) {
  const {deploymentId, releaseId, targetCommit, phase} = session;
  const beforeMutation = phase === 'REMOTE_CHECKPOINT_VERIFIED';
  const phases = ['TRAFFIC_BLOCKED','SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED'];
  if (!beforeMutation) phases.push('MUTATION_STARTED');
  const transitions = rows.filter(row => row.event === 'phase-transition');
  const cuts = rows.filter(row => row.event.startsWith('biometric-installation-'));
  const cut = cuts[0], prior = rows[cut?.sequence - 2];
  required(cuts.length === 1 && cut.event === 'biometric-installation-prepared' &&
    cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' && prior.event === 'lease-heartbeat' && prior.phase === cut.phase &&
    prior.sequence > transitions.at(beforeMutation ? -1 : -2).sequence &&
    (beforeMutation || cut.sequence < transitions.at(-1).sequence) &&
    Date.parse(cut.at) >= Date.parse(prior.at) && Date.parse(cut.at) < Date.parse(prior.details.leaseExpiresAt) &&
    cut.details.format === 'sabalan-biometric-installation/v1' && cut.details.releaseId === releaseId &&
    cut.details.targetCommit === targetCommit && digest(cut.details.legacyCheckpoint) &&
    digest(cut.details.independentReadback) && digest(cut.details.rollbackInventory) &&
    isDeepStrictEqual(transitions.slice(-phases.length).map(row => row.phase), phases) &&
    !rows.some(row => ['ROLLBACK_STARTED','RELEASE_STARTED','TRAFFIC_OPENED'].includes(row.phase) ||
      row.event === 'protected-configuration-verified' || (beforeMutation && row.phase === 'MUTATION_STARTED')));
  const maintenanceSha256 = session.maintenanceImages.planSha256;
  required(digest(maintenanceSha256));
  const rollbackReleaseSetSha256 = installationRollbackPin({targetCommit, maintenanceSha256}, session, rows[0].details);
  const challenge = {command: 'initialize', action: 'initialize', deploymentId, releaseId, targetCommit, phase,
    generation: 0, recoveryReference: null, leaseExpiresAt, heartbeat: rows.at(-1).hash, journalAnchor: null,
    images, containers: initial.expectedIds, databaseOid: pin.databaseOid, systemIdentifier: pin.systemIdentifier,
    installation: cut.hash, closureSha256: readerClosure(rows, session)};
  const member = sha(snapshot(base, {}));
  const observe = async () => {
    await guard();
    required(isDeepStrictEqual(await validateDeploymentHostJournal(active), rows) &&
      !fs.readdirSync(reports).some(name => /^(protected-configuration\.current|biometric-registry\.prepared)\.json($|\.)/.test(name)));
    const staged = Boolean(fs.lstatSync(registrySource, {throwIfNoEntry: false}));
    const fleet = observeReaders();
    required(isDeepStrictEqual(fleet.expectedIds, initial.expectedIds) &&
      fleet.rows.every((row, i) => row.Image === initial.rows[i].Image));
    if (staged) {
      required(!beforeMutation && fs.readdirSync(registrySource).length === 0);
      registry.readRegistry(registrySource, base);
      verifyBiometricFleet(registry, base, initial.expectedIds, fleet.rows);
      for (const row of fleet.rows) verifyRunningBind(row, true);
    } else for (const row of fleet.rows) {
      const values = row.Config.Env.filter(line => line.startsWith('BIOMETRIC_WORKSTATIONS_JSON='));
      required(values.length === 1 && isDeepStrictEqual(registry.parseRegistryBase(values[0].slice(values[0].indexOf('=') + 1)), base) &&
        !row.Config.Env.some(line => /^(BIOMETRIC_WORKSTATION_REGISTRY_DIR|ERP_API_QA_SHA256)=/.test(line)) &&
        !row.Mounts.some(m => m.Source === registrySource || m.Destination === registryTarget));
    }
    const dir = fs.lstatSync(journalRoot, {throwIfNoEntry: false});
    if (dir) required(dir.isDirectory() && dir.uid === 0 && (dir.mode & 0o7777) === 0o700 &&
      fs.realpathSync(journalRoot) === journalRoot && isDeepStrictEqual(fs.readdirSync(journalRoot),
        journalAnchor ? ['biometric-registry.jsonl'] : []));
    const journal = await validateDeploymentHostJournal(journalFile);
    required((journal.at(-1)?.hash ?? null) === journalAnchor);
    if (journalAnchor) required(readPinnedContent(journalFile, undefined, {maximum: 65536})
      .equals(Buffer.from(journal.map(row => JSON.stringify(row) + '\n').join(''))));
    const local = earlyFiles(localRoot, 0, mount.dev, false);
    const independent = earlyFiles(remoteRoot, mount.uid, mount.dev, true);
    const events = journal.map(row => row.event);
    if (events.at(-1) === 'blocked') events.pop();
    required(isDeepStrictEqual(events, ['started','stored','prepared'].slice(0, events.length)) &&
      (!journal.length || events.length > 0));
    const operationId = journal[0]?.details.operationId ?? null;
    const reference = events.length >= 2 ? journal[1].details.reference : null;
    let history = null, status = 'no-registration';
    if (staged) required(dir && local && independent);
    if (!journal.length) {
      required(!local?.length && !independent?.length);
    } else {
      required(staged && digest(operationId) && local && independent &&
        journal.every(row => row.deploymentId === deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
          row.details.action === 'initialize' && row.details.actor === session.owner && row.details.previous === null &&
          row.details.releaseId === releaseId && row.details.operationId === operationId &&
          (row.details.reference === undefined || row.details.reference === reference)));
      const start = operationId + '-installation.json';
      const request = local.find(file => file.name === start);
      required(request && isDeepStrictEqual(request, independent.find(file => file.name === start)));
      history = installationStartHistory(remoteRoot, trust, challenge, rows, operationId, cut, member);
      const archives = local.filter(file => file.name !== start);
      const copies = independent.filter(file => ![start, operationId + '-installation.signed'].includes(file.name));
      if (events.length === 1) {
        required(archives.length <= 1 && copies.length <= 1);
        const file = archives[0], copy = copies[0];
        if (file) required(file.name.endsWith('.pending') || file.name.endsWith('.sabrec'));
        if (copy) required(file?.name.endsWith('.sabrec') && (isDeepStrictEqual(copy, file) ||
          (copy.name === file.name + '.uploading' && (copy.size < file.size ||
            (copy.size === file.size && copy.checksum === file.checksum)))));
        status = file ? 'storage-incomplete' : 'started-incomplete';
      } else {
        required(digest(reference) && reference !== cut.details.legacyCheckpoint && journal[1].details.phase === 'initial' &&
          archives.length === 1 && archives[0].name === reference + '.sabrec' && isDeepStrictEqual(archives, copies) &&
          (events.length !== 3 || journal[2].details.reference === reference));
        status = 'stored-unsealed';
      }
    }
    return {status, staged, operationId, reference, history, local, independent};
  };
  const early = await observe();
  const guardCut = async () => {
    required(isDeepStrictEqual(await observe(), early));
    return true;
  };
  const review = independentRegistryReview({trust, store: reviewStore, local: memoryRoot, remote, guard: guardCut,
    challenge: {...challenge, command: 'inspect-early-installation', action: 'verify', journalAnchor,
      maintenanceSha256, rollbackReleaseSetSha256, early}});
  await review.request('early-interruption', {});
  const proof = await review.read('early-interruption');
  required(proof.operationId !== early.operationId && proof.installation === cut.hash && proof.initialMemberSha256 === member &&
    proof.encryptedBackup === (early.reference ?? cut.details.legacyCheckpoint) &&
    (early.reference || proof.independentReadback === cut.details.independentReadback) &&
    proof.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 && isDeepStrictEqual(proof.early, early));
  await mounted();
  await review.read('early-interruption');
  required(proof.expiresAt > Date.now() + 30000);
  return Object.freeze({status: early.status, staged: early.staged, installation: cut.hash, heartbeat: challenge.heartbeat,
    operationId: early.operationId, reviewOperationId: review.operationId, journalAnchor, generation: 0,
    recoveryReference: null, storedReference: early.reference, expiresAt: proof.expiresAt});
}

// The launcher authenticates the original bundle before import. Rebind this
// narrow operation to the persisted Maintenance plan and its actual files.
function pointerExecutor(session, reports, rows, cut, approvalSha256) {
  const {deploymentId, releaseId, targetCommit, phase, maintenanceImages} = session;
  const maintenanceSha256 = maintenanceImages.planSha256;
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const runner = 'deploy/scripts/protected-configuration.mjs';
  required(/^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) && digest(maintenanceSha256) &&
    isDeepStrictEqual(process.argv.slice(1), [path.join(root, runner), 'reconcile-installation-pointer',
      repository, path.join(reports, 'active-deployment-session.json'), deploymentId, releaseId, targetCommit, phase, approvalSha256]));
  const prior = rows[cut.sequence - 2];
  required(prior.event === 'lease-heartbeat' && prior.phase === cut.phase &&
    Date.parse(cut.at) >= Date.parse(prior.at) && Date.parse(cut.at) < Date.parse(prior.details.leaseExpiresAt) &&
    !rows.some(row => row.event.startsWith('biometric-installation-') && row !== cut));
  const installed = verifiedInstallationFiles(session, reports, rows);
  const executorSha256 = installed.get(installationExecutors.interruptionRecovery);
  required(digest(executorSha256));
  return {approvalSha256, maintenanceSha256, rollbackReleaseSetSha256: installationRollbackPin({targetCommit, maintenanceSha256},
    session, rows[0].details), executorSha256};
}

function verifiedInstallationFiles(session, reports, rows, recoveringReaders = false, handoff = false) {
  const {deploymentId, maintenanceImages} = session;
  required(/^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) && digest(maintenanceImages.planSha256));
  const record = readMaintenanceRecord(path.join(reports, 'maintenance-images-' + deploymentId + '.json'), maintenanceImages);
  required(isDeepStrictEqual(validateMaintenanceResume(session, rows[0], record, maintenanceImages), maintenanceImages));
  const plan = JSON.parse(Buffer.from(record.planRawBase64, 'base64').toString('utf8'));
  return installationFilesFromPlan(plan, recoveringReaders, handoff);
}

function installationFilesFromPlan(plan, recoveringReaders, handoff) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const runner = 'deploy/scripts/protected-configuration.mjs';
  required(/^sabalan-maintenance-image-selection\/v[12]$/.test(plan.format));
  const files = plan.operations.files;
  const installed = new Map();
  const pending = new Set([runner, 'deploy/scripts/deploy.sh', 'deploy/scripts/prebuilt-release-plan.mjs',
    'deploy/scripts/erp-generation-one-boundary.mjs', 'deploy/scripts/erp-enrollment-fleet.mjs',
    'deploy/scripts/erp-enrolled-cut.mjs', 'deploy/scripts/biometric-drain-executor.mjs',
    ...(recoveringReaders ? ['deploy/scripts/erp-api-carrier.mjs', 'deploy/scripts/browser-release-routing.mjs'] : []),
    'backend/scripts/maintenance-image-binding.mjs', 'backend/scripts/preserved-clamav-policy.mjs',
    'deploy/scripts/native_postgres.py', 'deploy/scripts/protected-erp-target.mjs',
    ...['host','controller','state','review','checkpoint','operations','binding'].map(role =>
      'deploy/scripts/biometric-registry-' + role + '.mjs'),
    ...['biometricRegistryRecovery','biometricWorkstationRegistry','deploymentHostJournal','deploymentCheckpointStorage']
      .map(service => 'backend/dist/services/' + service + '.js')]);
  // Publication runs from the reviewed operations checkout. Its Python
  // owner is outside the JS pack. A pointer-only repair does not publish.
  if (handoff) {
    pending.add(installationExecutors.publicationGates);
    for (const module of ['acquire', 'owner_sources', 'release_gates', 'gates_journal',
      'checkpoint_control', 'checkpoint_owner', 'checkpoint_retention', 'publication',
      'finish_journal', 'completed_readback', 'terminal_source', 'recovery_finish']) {
      pending.add('deploy/scripts/erp_sms_' + module + '.py');
    }
  }
  // The host and configuration runner each implement more than one role.
  // Revisit their full reviewed import graph before accepting a handoff.
  for (const name of pending) {
    required(Object.hasOwn(files, name) && digest(files[name]));
    const bytes = readPinnedContent(path.join(root, name), files[name]);
    for (const dependency of configurationImports(name, bytes, true) ?? []) pending.add(dependency);
    installed.set(name, files[name]);
  }
  return installed;
}

// Inspection never writes the pointer. The separate repair entry requires a
// different signed decision for the exact completed initialization.
async function inspectInterruption({challenge, cut, rows, guardCut, inspectFleet, preparation,
  repairing, inspected, lifecycle, approvalSha256, session, allowCommit, mounted, pin,
  journalAnchor, journalFile, validateDeploymentHostJournal, state, registry, recovery, store, actor, leaseToken,
  base, initial, reports, checkpointStorage, journalRoot, localRoot, remoteRoot, memoryRoot, trust, reviewStore}) {
  const {deploymentId, releaseId} = challenge;
  const record = privateDocument(preparation, 0o400, 1024);
  const {operationId, reference} = record;
  required(digest(operationId) && digest(reference) && reference !== cut.details.legacyCheckpoint);
  const journalBytes = readPinnedContent(journalFile, undefined, {maximum: 65536});
  const journal = await validateDeploymentHostJournal(journalFile);
  required(journalBytes.equals(Buffer.from(journal.map(row => JSON.stringify(row) + '\n').join(''))));
  const events = journal.map(row => row.event).join('/');
  const completed = events === 'started/stored/prepared/completed';
  required((completed || events === 'started/stored/prepared' || events === 'started/stored/prepared/reconcile') &&
    journal.at(-1).hash === journalAnchor && journal[1].details.phase === 'initial' &&
    journal.every((row, i) => row.deploymentId === deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
      row.details.action === 'initialize' && row.details.actor === actor && row.details.operationId === operationId &&
      row.details.releaseId === releaseId && row.details.previous === null && (!i || row.details.reference === reference)) &&
    isDeepStrictEqual(record, {generation: 1, previous: null, reference, journalAnchor: journal[2].hash, operationId}));
  const pointer = inspected?.value ?? state.current();
  const next = {generation: 1, recoveryReference: reference};
  let linked = false;
  const executor = repairing ? pointerExecutor(session, reports, rows, cut, approvalSha256) : null;
  if (repairing) required(completed && pointer === null);
  const expected = snapshot(base, {});
  const member = sha(expected);
  const observe = async () => {
    await guardCut();
    required((inspected ? isDeepStrictEqual(state.inspectGenerationOne(), inspected) :
      isDeepStrictEqual(state.current(), linked ? next : pointer)) &&
      isDeepStrictEqual(privateDocument(preparation, 0o400, 1024), record) &&
      !fs.readdirSync(reports).some(name => name !== inspected?.pending &&
        /^(protected-configuration\.current|biometric-registry\.prepared)\.json\./.test(name)) &&
      readPinnedContent(journalFile, sha(journalBytes), {maximum: 65536}).equals(journalBytes));
    if (!pointer) {
      for (const root of [localRoot, remoteRoot]) {
        const evidence = path.join(root, operationId + '-evidence.json');
        required(!fs.lstatSync(evidence, {throwIfNoEntry: false}) &&
          !fs.lstatSync(evidence + '.uploading', {throwIfNoEntry: false}));
      }
    }
    const files = fs.readdirSync(registrySource);
    const published = isDeepStrictEqual(files, ['workstations.json']);
    required((published || !files.length) && (!completed || published) &&
      (!pointer || (completed && isDeepStrictEqual(pointer, {generation: 1, recoveryReference: reference}))) &&
      isDeepStrictEqual(registry.readRegistry(registrySource, base, published), {}));
    const history = installationHistory(remoteRoot, trust, challenge, rows, record, cut, member);
    const recorded = rows.some(row => row.event === 'biometric-installation-completed');
    if (recorded) required(pointer && !repairing && completed);
    if (pointer) {
      const evidence = pointerEvidence({local: localRoot, remote: remoteRoot, trust, challenge, rows, record,
        journalAnchor, history, linkedTemporary: Boolean(inspected?.pending), staged: initial.staged,
        sessionPath: path.join(reports, 'active-deployment-session.json'), rollbackReleaseSetSha256: recorded ? installationRollbackPin({
          targetCommit: challenge.targetCommit, maintenanceSha256: session.maintenanceImages.planSha256,
        }, session, rows[0].details) : undefined});
      const status = evidence.remoteSha256 ? 'committed' : 'pointer-evidence-pending';
      required(status === 'committed' || !recorded);
      if (recorded) {
        const enrolled = enrolledCut({rows, session, pointer: state.inspectGenerationOne(),
          current: state.current(), record, journalAnchor});
        required(enrolled.legacyCheckpoint === cut.details.legacyCheckpoint &&
          enrolled.recoveryReference === reference);
      }
      return {status, preparation: record, history, evidence};
    }
    const status = linked ? 'committed' : completed ? 'pointer-pending' : published ? 'published-pending' : 'sealed-absent';
    return {status, preparation: record, history};
  };
  const interruption = await observe();
  const pointerRecovery = repairing ? {...executor, installation: cut.hash, heartbeat: challenge.heartbeat,
    operationId, preparedAnchor: record.journalAnchor, journalAnchor, ...next} : null;
  if (repairing) required(interruption.status === 'pointer-pending');
  const guard = async () => {
    required(isDeepStrictEqual(await observe(), linked ? {...interruption, status: 'committed'} : interruption));
    return true;
  };
  const kind = repairing ? 'pointer-recovery' : 'interruption';
  const binding = {...challenge, command: repairing ? 'reconcile-installation-pointer' : 'inspect-installation',
    action: repairing ? 'reconcile' : 'verify', journalAnchor, generation: pointer?.generation ?? 0,
    recoveryReference: pointer?.recoveryReference ?? null, interruption, ...(repairing ? {pointerRecovery} : {})};
  const review = independentRegistryReview({trust, store: reviewStore, local: localRoot, remote: remoteRoot,
    guard, challenge: binding});
  const checkRecoveryWriter = issued => {
    for (const root of [localRoot, remoteRoot]) {
      const attempts = fs.readdirSync(root).filter(name => /-pointer-recovery\.json(?:\.uploading)?$/.test(name));
      required(isDeepStrictEqual(attempts, issued ? [review.operationId + '-pointer-recovery.json'] : []));
    }
  };
  if (repairing) checkRecoveryWriter(false);
  await review.request(kind, {});
  const proof = await review.read(kind);
  required(proof.installation === cut.hash && proof.encryptedBackup === reference &&
    proof.initialMemberSha256 === member && isDeepStrictEqual(proof.interruption, interruption));
  if (rows.some(row => row.event === 'biometric-installation-completed')) {
    required(initial.staged && proof.recoveryReadySha256 === initial.staged.recoveryReadySha256);
  }
  if (repairing) {
    required(proof.operationId !== operationId && isDeepStrictEqual(proof.pointerRecovery, pointerRecovery) &&
      Number.isSafeInteger(proof.validFrom) && proof.validFrom >= Date.parse(rows.at(-1).at) &&
      proof.validFrom <= Date.now() && proof.manifest?.interruptionRecovery === executor.executorSha256 &&
      proof.rollbackReleaseSetSha256 === executor.rollbackReleaseSetSha256);
    authenticatedHandoff(proof, {maintenanceSha256: executor.maintenanceSha256, approvalSha256}, executor.rollbackReleaseSetSha256);
  }
  const assertOwnership = async () => {
    await review.read(kind);
    if (repairing) required(proof.validFrom <= Date.now() && proof.expiresAt > Date.now() + 30000);
    return true;
  };
  const adapter = await recovery.createBiometricRecoveryAdapter({
    actor, operationId: review.operationId, releaseId, action: completed ? 'verify' : 'reconcile',
    baseJson: initial.baseJson, store, deploymentId, deploymentReleaseId: releaseId, leaseToken,
    journalRoot, localRoot, remoteRoot, memoryRoot, journalAnchor,
    localKey: checkpointStorage.readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY'),
    remotePublicKey: checkpointStorage.readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY'),
    assertControllerOwnership: assertOwnership, assertFirstInstallation: async () => false,
    sealPreparation: async () => false,
  });
  required(adapter.generation === Number(completed) && adapter.recoveryReference === (completed ? reference : null));
  await readBack(adapter, reference, expected);
  const finalFleet = await inspectFleet();
  await assertOwnership();
  if (repairing) {
    const evidence = await adapter.evidence();
    required(isDeepStrictEqual(evidence, {...next, journalAnchor}));
    const guardWrite = async () => {
      await inspectFleet();
      await adapter.assertOwnership();
      required(isDeepStrictEqual(pointerExecutor(session, reports, rows, cut, approvalSha256), executor));
      await assertOwnership();
      checkRecoveryWriter(true);
    };
    await mounted();
    required(isDeepStrictEqual(databaseIdentity(), pin));
    await state.publish(evidence, {
      createOnlyUntil: proof.expiresAt, guard: guardWrite, onLinked: () => { lifecycle.linked = true; },
      async verifyPreparation(pending, observed) {
        required(isDeepStrictEqual(pending, record) && isDeepStrictEqual(observed, evidence));
        await readBack(adapter, reference, expected);
        return isDeepStrictEqual(await adapter.evidence(), evidence);
      },
    });
    allowCommit(next);
    linked = true;
    await guardWrite();
    await review.seal({installation: cut.hash, operationId, ...evidence, result: 'pointer-recovered'});
    const archived = () => pointerEvidence({local: localRoot, remote: remoteRoot, trust, challenge, rows, record,
      journalAnchor, history: interruption.history, linkedTemporary: false});
    const receipt = archived();
    required(receipt.writer === review.operationId && digest(receipt.remoteSha256));
    lifecycle.sealed = true;
    await guardWrite();
    required(isDeepStrictEqual(archived(), receipt));
    return Object.freeze({status: 'committed', installation: cut.hash, heartbeat: challenge.heartbeat,
      operationId, reviewOperationId: review.operationId, ...evidence, preparedReference: reference,
      expiresAt: proof.expiresAt});
  }
  const completedEntry = rows.find(row => row.event === 'biometric-installation-completed');
  if (completedEntry) {
    required(interruption.status === 'committed' && binding.generation === 1 &&
      isDeepStrictEqual(finalFleet.staged, initial.staged) && digest(finalFleet.staged?.stagedFleetSha256));
  }
  return Object.freeze({status: interruption.status, installation: cut.hash, heartbeat: challenge.heartbeat,
    ...(completedEntry ? {completionHash: completedEntry.hash, legacyCheckpoint: cut.details.legacyCheckpoint,
      stagedFleetSha256: finalFleet.staged.stagedFleetSha256} : {}),
    operationId, reviewOperationId: review.operationId, journalAnchor, generation: binding.generation,
    ...(interruption.status === 'pointer-evidence-pending' ? {
      evidenceOperationId: interruption.evidence.writer, linkedTemporary: interruption.evidence.linkedTemporary,
    } : {}),
    recoveryReference: binding.recoveryReference, preparedReference: reference, expiresAt: proof.expiresAt});
}

async function pc03Scope({session, rows, current, journalAnchor, journalRoot, localRoot, reviewStore,
  remoteRoot, memoryRoot, checkpointStorage, trust, guard, mounted, registry, recovery, store, actor,
  initial, base, images, pin, leaseExpiresAt, validateDeploymentHostJournal, journalFile, work, settings, state, allowCommit}) {
  const {bindPc03Registration, consumePc03Frame, verifyPc03Decision, verifyPc03Journal} = await import('./biometric-pc03.mjs');
  const {deploymentId, releaseId, targetCommit, leaseToken, phase} = session;
  const {reports} = settings;
  const {frame, bindingSha256} = work;
  const baseJson = settings.composeBase();
  const workstationId = 'SABALAN-ACCOUNTING-PC03';
  const pointer = state.inspectGenerationOne();
  required(pointer?.pending === null && isDeepStrictEqual(pointer.value, current) &&
    baseJson === initial.baseJson && current.generation === 1 &&
    isDeepStrictEqual(rows[0].details.protectedConfiguration, current) &&
    rows[0].phase === 'PREFLIGHT' && rows[1].event === 'database-lease-acquired' &&
    rows.slice(1).every((row,i) => row.phase === phase && (!i || row.event === 'lease-heartbeat')));
  const installed = verifiedInstallationFiles(session, reports, rows);
  const preparationFile = path.join(reports, 'biometric-registry.prepared.json');
  const original = privateDocument(preparationFile, 0o400, 1024);
  const prefix = await validateDeploymentHostJournal(journalFile);
  const archive = path.join(reports, 'deploy-' + releaseId + '.journal.jsonl');
  const archiveSha256 = sha(readPinnedContent(archive, undefined, {maximum:16 * 1024 ** 2}));
  const terminal = await validateDeploymentHostJournal(archive);
  const prior = terminal.slice(0,-4), beat = prior.at(-1);
  const {receipt, inventory:recorded} = generationOneBoundary({rows:prior, registry:prefix.slice(0,4), current});
  required(isDeepStrictEqual(terminal.slice(-4).map(row => [row.event,row.phase]), [
    ['phase-transition','TRAFFIC_OPENED'], ['lease-heartbeat','TRAFFIC_OPENED'],
    ['maintenance-deactivation-requested','TRAFFIC_OPENED'], ['deployment-finished','COMPLETED']]) &&
    terminal.every(row => row.deploymentId === 'deploy-' + releaseId) &&
    isDeepStrictEqual(terminal[0].details.maintenanceImages, session.maintenanceImages) &&
    receipt.details.targetCommit === targetCommit && journalAnchor === prefix[6].hash &&
    isDeepStrictEqual(original, {generation:1, previous:null, reference:current.recoveryReference,
      journalAnchor:prefix[2].hash, operationId:prefix[0].details.operationId}));
  // Replay the archived decisions as historical evidence only. Both signed
  // requests must cover this exact fleet and checkpoint before seeking add
  // authority. The separate active session remains the only live lease.
  const historical = {deploymentId:receipt.deploymentId, releaseId, targetCommit, phase:beat.phase};
  const operationId = prefix[4].details.operationId;
  required(digest(operationId));
  const history = installationHistoryReader(remoteRoot, fs.statSync(remoteRoot));
  const verifier = admissionHistoryVerifier();
  const historicalReview = () => {
    const evidence = {...current, journalAnchor};
    const deployment = {...historical, ...current, checkpointReference:prefix[5].details.reference};
    let decision;
    for (const kind of ['carrier','deployment','evidence']) {
      const expected = {format:'sabalan-biometric-review/v1', kind, operationId,
        command:'verify-enrollment', action:'checkpoint', ...historical, ...current,
        leaseExpiresAt:Date.parse(beat.details.leaseExpiresAt), heartbeat:beat.hash, journalAnchor:prefix[3].hash,
        images, containers:initial.expectedIds, databaseOid:pin.databaseOid, systemIdentifier:pin.systemIdentifier,
        ...(kind === 'deployment' ? {deployment} : kind === 'evidence' ? {evidence} : {})};
      const name = operationId + '-' + kind;
      const raw = history(name + '.json');
      required(raw.equals(readPinnedContent(path.join(localRoot, name + '.json'), undefined, {maximum:65536})) &&
        isDeepStrictEqual(JSON.parse(raw), expected));
      if (kind === 'evidence') continue;
      const signed = verifier.verify(JSON.parse(history(name + '.signed')));
      const proof = signed.proof;
      required(signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
        signed.kind === kind && signed.requestSha256 === sha(raw) &&
        proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
        proof.operationId === operationId && proof.releaseId === releaseId && isDeepStrictEqual(proof.images, images) &&
        proof.recoveryReference === current.recoveryReference &&
        [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest) &&
        Number.isSafeInteger(proof.expiresAt) && proof.expiresAt <= expected.leaseExpiresAt &&
        proof.expiresAt > Date.parse(prefix[6].at));
      if (kind === 'deployment') decision = proof;
    }
    completedEnrollmentCheckpoint({registry:prefix, prefix:prefix.slice(0,4),
      session:{...historical, owner:prefix[0].details.actor}, evidence,
      operation:decision.operationId, binding:decision.deployment, beat, now:Date.parse(terminal.at(-4).at)});
  };
  historicalReview();

  const readers = recorded.details.inventory.readers.filter(reader => reader.service !== 'backend');
  const carriers = initial.rows.map(row => ({service:row.Config.Labels['com.docker.compose.service'],
    id:row.Id, image:row.Image, instanceSha256:sha(JSON.stringify([row.State.Pid,row.State.StartedAt,row.RestartCount]))}));
  const pins = {readers, carriers};
  const measure = entries => {
    const bytes = snapshot(base, entries);
    try { return sha(bytes); } finally { bytes.fill(0); }
  };
  let bound, proposedMemberSha256;
  consumePc03Frame(Buffer.from(frame), provisioningJson => {
    bound = bindPc03Registration({baseJson, provisioningJson, bindingSha256, inventory:pins});
    proposedMemberSha256 = measure(registry.parseRegistrySnapshot(provisioningJson, base));
  });
  const challenge = {command:'register-pc03', action:'add', actor, workstationId, deploymentId, releaseId,
    targetCommit, phase, ...current, leaseExpiresAt, heartbeat:rows.at(-1).hash, journalAnchor, images,
    containers:initial.expectedIds, databaseOid:pin.databaseOid, systemIdentifier:pin.systemIdentifier,
    maintenanceSha256:session.maintenanceImages.planSha256, archiveSha256, inventory:pins, bindingSha256,
    currentMemberSha256:measure({}), proposedMemberSha256};
  let sealed, completed, backup;
  const guardCut = async () => {
    await guard();
    required(isDeepStrictEqual(verifiedInstallationFiles(session, reports, rows), installed) &&
      !fs.readdirSync(reports).some(name => /^(protected-configuration\.current|biometric-registry\.prepared)\.json\./.test(name)));
    readPinnedContent(archive, archiveSha256, {maximum:16 * 1024 ** 2});
    const record = privateDocument(preparationFile, 0o400, 1024);
    required((!completed && isDeepStrictEqual(record, original)) || (sealed && isDeepStrictEqual(record, sealed)));
    if (!completed) required(isDeepStrictEqual(state.inspectGenerationOne(), pointer));
  };
  const review = independentRegistryReview({trust, store:reviewStore, local:localRoot, remote:remoteRoot,
    guard:guardCut, challenge});
  const scope = {...challenge, operationId:review.operationId};
  const inspectFleet = async () => {
    await guardCut();
    const observed = inventory();
    verifyBiometricFleet(registry, base, initial.expectedIds, observed.rows);
    // Match the archived enrollment identities without treating the new
    // registration session as an original GATES_PASSED deployment session.
    const worker = observed.rows.find(row => row.Config.Labels['com.docker.compose.service'] === 'backend');
    required(isDeepStrictEqual(observed.expectedIds, initial.expectedIds) &&
      worker.Image === session.controlImage && worker.Image === recorded.details.inventory.candidateBackend &&
      worker.Config.Labels['io.sabalan.performance.source-commit'] === targetCommit &&
      worker.Config.Env.includes('APP_COMMIT=' + targetCommit) &&
      worker.Config.Env.includes('DEPLOYMENT_RELEASE_ID=' + releaseId) &&
      observed.rows.every(row => row.RestartCount === 0 && row.State.ExitCode === 0));
    const entries = registry.readRegistry(registrySource, base, true);
    if (!completed && isDeepStrictEqual(entries, {})) bound.verifyEmpty({...observed, entries});
    else {
      required(sealed);
      bound.verifyPublished({...observed, entries});
    }
    for (const row of observed.rows) verifyRunningBind(row);
    return observed;
  };
  const checkJournal = async (record, evidence) => {
    const journal = await validateDeploymentHostJournal(journalFile);
    required(isDeepStrictEqual(journal.slice(0,prefix.length), prefix));
    return verifyPc03Journal(scope, journal.slice(prefix.length), record, evidence);
  };
  await inspectFleet();
  await review.request('registration', {});
  await requestIndependentReview(review,'register-pc03','registration');
  const assertOwnership = async () => {
    const first = await review.read('registration');
    verifyPc03Decision(first, challenge, null, Date.now());
    if (sealed) {
      const proposed = await review.read('registration-prepared');
      verifyPc03Decision(proposed, challenge, sealed, Date.now());
      required(proposed.currentBackup === backup && proposed.currentMemberSha256 === challenge.currentMemberSha256 &&
        proposed.independentReadback !== first.independentReadback && proposed.independentAdmission !== first.independentAdmission);
    }
    await guardCut();
    return true;
  };
  await assertOwnership();
  const owner = Object.freeze({...scope, inventory:pins, baseJson, reports, leaseToken, store, registry, recovery,
    checkpointStorage, assertOwnership, inspectFleet, assertFirstInstallation:async () => false,
    async verifiedStorage() {
      await mounted();
      await assertOwnership();
      required(isDeepStrictEqual(await validateDeploymentHostJournal(journalFile), prefix));
      return {localRoot, remoteRoot, memoryRoot, journalRoot, journalAnchor};
    },
    async pinPreparation(record) {
      required(!sealed);
      await assertOwnership();
      historicalReview();
      backup = await checkJournal(record);
      await review.request('registration-prepared', {preparation:record, currentBackup:backup});
      await requestIndependentReview(review,'register-pc03','registration-prepared');
      sealed = structuredClone(record);
      await assertOwnership();
      await inspectFleet();
      required(await checkJournal(record) === backup && isDeepStrictEqual(registry.readRegistry(registrySource, base, true), {}));
      return true;
    },
    async verifyPreparation(record, evidence) {
      required(!completed && isDeepStrictEqual(record, sealed) && await checkJournal(record, evidence) === backup);
      await assertOwnership();
      completed = structuredClone(evidence);
      await inspectFleet();
      allowCommit({generation:2, recoveryReference:evidence.recoveryReference});
      return true;
    }});
  liveOwners.add(owner);
  try {
    await registerNativePc03(owner, frame, bindingSha256);
    required(completed && await checkJournal(sealed, completed) === backup);
    await assertOwnership();
    await review.seal(completed);
    historicalReview();
    await inspectFleet();
    await assertOwnership();
    required(isDeepStrictEqual(state.current(), {generation:2, recoveryReference:completed.recoveryReference}) &&
      await checkJournal(sealed, completed) === backup);
  } finally { liveOwners.delete(owner); }
}
