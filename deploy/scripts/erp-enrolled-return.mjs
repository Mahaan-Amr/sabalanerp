import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from './biometric-registry-state.mjs';
import {validatePreservationJournal} from './preserved-clamav.mjs';
import {verifyBiometricFleet} from './biometric-registry-binding.mjs';
import {enrolledCut, enrollmentWorker} from './erp-enrolled-cut.mjs';
import {archivedEnrollmentReaders} from './erp-enrollment-archived-readers.mjs';
import {readReturnEnrollment} from './erp-release-enrollment-history.mjs';
import {archivedPin} from './erp-release-member-context.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const member of Object.values(value)) freeze(member);
    Object.freeze(value);
  }
  return value;
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const failure = () => new Error('ERP_ENROLLED_RETURN_UNPROVEN');
function check(value) { if (!value) throw failure(); }
const phases = ['MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED'];

function unique(rows, event) {
  const found = rows.filter(row => row.event === event);
  check(found.length === 1);
  return found[0];
}

function prefix({session, rows}) {
  check(phases.includes(session.phase) && session.bootstrap === false &&
    session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only');
  validatePreservationJournal(rows);
  const receipt = unique(rows, 'biometric-installation-completed');
  check(rows.every(row => row.deploymentId === session.deploymentId &&
    !['GATES_PASSED','TRAFFIC_OPENED','ROLLBACK_STARTED','RECOVERY_REQUIRED'].includes(row.phase) &&
    !['deployment-finished','maintenance-deactivation-requested','protected-configuration-verified'].includes(row.event)));
  let phase = phases[0], lower = Date.parse(receipt.at);
  let expiry = Date.parse(rows[receipt.sequence - 2].details.leaseExpiresAt);
  for (const row of rows.slice(receipt.sequence)) {
    const at = Date.parse(row.at);
    check(lower <= at && at < expiry);
    if (row.event === 'phase-transition') {
      phase = phases[phases.indexOf(phase) + 1];
      check(phase && row.phase === phase && !Object.hasOwn(row, 'details'));
    } else {
      check(row.phase === phase && row.event === 'lease-heartbeat' &&
        same(Object.keys(row.details), ['leaseExpiresAt']));
      expiry = Date.parse(row.details.leaseExpiresAt);
      check(lower <= expiry - 1200000 && expiry - 1200000 <= at && at < expiry);
    }
    lower = at;
  }
  check(phase === session.phase && rows.at(-1).event === 'lease-heartbeat' &&
    lower <= Date.now() && expiry > Date.now() + 30000);
  return receipt;
}

// The host supplies only private in-process readers under the current FD9
// and lease. Its live ownership guard must independently authenticate the
// original prefix and any later append. No historical session can own it.
// recheckArchive remains usable during owner-controlled removal, where a
// separate live census must prove the exact expected gap before creation.
export async function readEnrolledReturn(options) {
  try {
    const receipt = prefix(options.context);
    return await observe(options, receipt);
  } catch {
    throw failure();
  }
}

// Derive the enrolled Worker from the authenticated two-role digest. The
// Engine's current name or the order of the sorted IDs cannot identify it.
function archivedPair({readInstallation, verifier}, historical, staged, inventory) {
  const receipt = historical.rows.at(-1);
  const stem = receipt.details.operationId + '-installation';
  const raw = readInstallation(stem + '.json');
  const decision = verifier.verify(JSON.parse(readInstallation(stem + '.signed')));
  check(Buffer.isBuffer(raw) && raw.length <= 65536 && decision.requestSha256 === sha(raw));
  const {containers} = JSON.parse(raw);
  check(Array.isArray(containers) && containers.length === 2);
  const [worker, api] = inventory.carriers;
  const {stagedFleetSha256} = staged;
  const candidates = containers.filter(id => hash(containers.map(other => id === other
    ? [other, worker.service, worker.image, null]
    : [other, api.service, api.image, inventory.readers[1].buildId])) === stagedFleetSha256);
  check(candidates.length === 1);
  const enrollment = {enrolledId:candidates[0], stagedFleetSha256,
    enrolledCutSha256:hash([stagedFleetSha256,receipt.hash,receipt.details.recoveryReference])};
  const pair = archivedEnrollmentReaders({rows:historical.rows, enrollment, staged, raw, decision});
  return {enrollment,pair};
}

async function archive(options, receipt, inventory, inventorySha256) {
  const {context, readHost, read, verifier, workerReference:reference} = options;
  const historical = {session:{...context.session, phase:receipt.phase}, rows:context.rows.slice(0,receipt.sequence)};
  const first = await readHost(historical);
  const {staged} = first.initial;
  const {enrollment, pair} = archivedPair(options, historical, staged, inventory);
  const verified = await readReturnEnrollment({...options, enrollment, async readHost(cut) {
    const host = await readHost(cut);
    check(same(host.initial.staged, staged) && same(host.base, first.base));
    return {...host, initial:{staged, ...pair}};
  }});
  enrolledCut({...historical, ...verified});
  const pin = archivedPin({read, verifier, context, staged, receipt, inventory, inventorySha256, reference});
  const signed = read(staged.operationId + '-installation-gate.signed');
  const evidence = verifier.verify(JSON.parse(signed)).proof.readerRecovery;
  check(pin.decisions[0] === sha(signed) && pin.decisions[1] === staged.decision &&
    hash(evidence) === staged.recoveryReadySha256);
  return {verified, pin, evidence, enrollment, pair, base:first.base};
}

function fleet(options, snapshot, inventory, receipt) {
  const {readerCensus, requireNeverStartedReader, preservedReaderMounts, checkCreatedIdentity, registry} = options;
  const {pair, enrollment, base} = snapshot;
  const rows = readerCensus();
  check(rows.length === 2);
  const {session} = options.context;
  const [worker, api] = inventory.carriers.map(old => {
    const row = rows.find(item => item.Config.Labels['com.docker.compose.service'] === old.service);
    const labels = row.Config.Labels;
    check(digest(row.Id) && row.Name === '/sabalanerp-' + old.service + '-1' &&
      row.Config.Image === row.Image && row.State.Status === 'created' &&
      row.State.StartedAt === '0001-01-01T00:00:00Z' && row.State.FinishedAt === row.State.StartedAt &&
      row.State.Pid === 0 && row.State.Running === false && row.RestartCount === 0 &&
      same(row.HostConfig.RestartPolicy,{Name:'no',MaximumRetryCount:0}) &&
      !row.Config.Env.some(line => /^(DEPLOYMENT_SMS_|DEPLOYMENT_LEASE_TOKEN=|SABALAN_DIRECT_TARGET=|DEPLOYMENT_ACCOUNTING_GRANT_SHA256=)/.test(line)) &&
      labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False' &&
      labels['com.docker.compose.image'] === row.Image && digest(labels['com.docker.compose.config-hash']) &&
      !Object.hasOwn(labels,'com.docker.compose.replace') && !row.HostConfig.Init && !row.HostConfig.PidMode &&
      !row.HostConfig.CapAdd?.length && !row.HostConfig.Devices?.length &&
      new Set(row.Config.Env.map(line => line.split('=',1)[0])).size === row.Config.Env.length &&
      row.Config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1') &&
      requireNeverStartedReader(row) === undefined && preservedReaderMounts(row,old,true) === undefined);
    return row;
  });
  const expected = enrollmentWorker(inventory, Date.parse(receipt.at));
  const replacing = worker.Id !== pair.workerId;
  const commit = replacing ? session.targetCommit : expected.commit;
  const labels = worker.Config.Labels;
  check(worker.Image === (replacing ? session.controlImage : expected.image) &&
    labels['io.sabalan.performance.source-commit'] === commit && !Object.hasOwn(labels,'io.sabalan.browser.build-id') &&
    worker.Config.Env.includes('APP_COMMIT=' + commit) &&
    !worker.Config.Env.some(line => line.startsWith('BACKEND_RUNTIME_ROLE=') && line !== 'BACKEND_RUNTIME_ROLE=standalone') &&
    api.Id === pair.apiId && api.Image === inventory.readers[1].image &&
    api.Config.Labels['io.sabalan.browser.build-id'] === inventory.readers[1].buildId &&
    api.Config.Env.includes('ERP_API_BUILD_ID=' + inventory.readers[1].buildId) &&
    api.Config.Env.includes('ERP_API_IMAGE=' + api.Image) && api.Config.Env.includes('BACKEND_RUNTIME_ROLE=erp-api') &&
    api.Config.Env.includes('ERP_API_WORKER_SHA256=' + inventory.priorWorker));
  let identity = null;
  if (replacing) {
    check(session.phase === 'RELEASE_STARTED' && worker.Id !== api.Id &&
      inventory.carriers.every(row => row.id !== worker.Id) &&
      worker.Config.Env.includes('DEPLOYMENT_RELEASE_ID=' + session.releaseId) &&
      worker.Config.Env.includes('PERFORMANCE_RELEASE_COMMIT=' + commit) &&
      worker.Config.Env.includes('PERFORMANCE_RELEASE_BACKEND_IMAGE=' + session.controlImage));
    identity = Object.freeze({name:'sabalanerp-backend-1',service:'backend',image:worker.Image,
      configHash:labels['com.docker.compose.config-hash']});
  } else check(checkCreatedIdentity(rows, enrollment.stagedFleetSha256) === undefined);
  const stagedIds = [worker.Id,api.Id];
  verifyBiometricFleet(registry,base,stagedIds,rows);
  return {stagedIds, fingerprint:hash(rows), identity};
}

async function observe(options, receipt) {
  const {context,workerReference,readAcknowledgements} = options;
  const {rows,session,pin,assertOwnership} = context;
  const {inventory,inventorySha256} = unique(rows,'biometric-reader-inventory').details;
  const owner = process.pid, original = hash([rows,session,pin]);
  async function guard() {
    check(owner === process.pid && context.assertOwnership === assertOwnership && await assertOwnership() === true &&
      context.session === session && context.rows === rows && prefix(context) === receipt &&
      hash([rows,session,context.pin]) === original);
  }
  await guard();
  const first = await archive(options,receipt,inventory,inventorySha256);
  const fingerprint = hash(first);
  const live = fleet(options,first,inventory,receipt);
  const {verified:{staged},pin:source,enrollment,evidence} = first;
  let busy = false, failed = false;
  async function verify(includeFleet) {
    try {
      check(!busy && !failed);
      busy = true;
      await guard();
      const saved = await archive(options,receipt,inventory,inventorySha256);
      check(hash(saved) === fingerprint && hash(first) === fingerprint);
      const ack = await readAcknowledgements({context,enrollment,identity:live.identity,workerReference});
      check(live.identity ? same(ack,{step:'created',createdId:live.stagedIds[0],heartbeat:rows.at(-1).hash}) : ack === null);
      await guard();
      if (includeFleet) check(same(fleet(options,saved,inventory,receipt),live));
      await guard();
      check(!failed);
      busy = false;
      return true;
    } catch {
      failed = true;
      throw failure();
    }
  }
  const recheck = () => verify(true), recheckArchive = () => verify(false);
  await recheck();
  const {stagedIds} = live;
  const facts = inventory.carriers.map(({service},i) => [service,stagedIds[i],true,'0001-01-01T00:00:00Z']);
  const prior = {decision:source.decisions[0],reference:workerReference,facts,inventorySha256,
    definitionSha256:source.definitionSha256,reason:'BIOMETRIC_ENROLLMENT_PAIR_CREATED_HOLD'};
  return freeze({...structuredClone({inventory,inventorySha256,stagedIds,prior,workerReference,enrollment,staged,evidence}),
    recoveryReference:receipt.details.recoveryReference, decisionSha256:staged.decision,
    gateDecisionSha256:prior.decision,definitionSha256:source.definitionSha256,recheck,recheckArchive});
}
