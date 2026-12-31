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
const phases = ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'];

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
    !['TRAFFIC_OPENED','ROLLBACK_STARTED','RECOVERY_REQUIRED'].includes(row.phase) &&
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
  if(phase==='GATES_PASSED') check(rows.at(-2).event==='phase-transition' && rows.at(-2).phase===phase &&
    rows.at(-3).event==='lease-heartbeat' && rows.at(-3).phase==='RELEASE_STARTED');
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

// Match the two closed lifetimes against the archived drain and the signed
// enrollment. A stopped state without both predecessor records is insufficient.
export function closedReleasePair(input) {
  return releasePair(input,null);
}

function releasePair({session,inventory,terminals,rows,read,systemIdentifier,databaseOid},step) {
  check(['RELEASE_STARTED','GATES_PASSED'].includes(session.phase) && session.bootstrap === false &&
    inventory.carriers.length === 2 && rows.length === 2 && terminals.length === 2 &&
    terminals.every(digest) && new Set(terminals).size === 2 &&
    inventory.priorWorker === inventory.carriers[0].activeClaimSha256 &&
    inventory.candidateBackend === session.controlImage && inventory.previousBackend !== session.controlImage &&
    /^[1-9][0-9]*$/.test(systemIdentifier) && /^[1-9][0-9]*$/.test(databaseOid));
  const seen = new Set(), ids = new Set(inventory.carriers.map(item=>item.id));
  const encode = obj=>JSON.stringify(obj,(_,item)=>item && typeof item==='object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item)
    .replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n';
  function terminal(dir,name,role,running=false) {
    const raw = read(dir+'/'+name,0o600,16384);
    const t = JSON.parse(raw);
    check(Buffer.isBuffer(raw) && raw.length<=16384 && raw.equals(Buffer.from(encode(t))) &&
      t.role === role && t.format === 'sabalan-runtime-native/v1' &&
      (running ? t.phase==='ACTIVE' : t.phase==='QUIESCENT' && t.nativeReaped === true &&
        t.databaseQuiet === true && t.nativeStatus === 0 && typeof t.stoppedBySignal === 'boolean' && digest(t.activeClaimSha256)) &&
      /^[a-f0-9]{48}$/.test(t.instanceId) && t.namespace === 'sabalan-rt-'+t.instanceId &&
      t.clusterIdentifier === systemIdentifier && same(t.initialDatabase,{name:'sabalanerp',oid:databaseOid}) &&
      t.guardian.pid === 1 && /^pid:\[[1-9][0-9]*\]$/.test(t.guardian.pidNamespace) &&
      !seen.has(t.namespace) && !seen.has(t.guardian.pidNamespace));
    seen.add(t.namespace); seen.add(t.guardian.pidNamespace);
    if (running) return {active:t,claim:sha(raw),sha256:sha(raw)};
    const active = {...t,phase:'ACTIVE'};
    for(const name of ['nativeReaped','databaseQuiet','nativeStatus','stoppedBySignal','activeClaimSha256']) delete active[name];
    check(sha(encode(active)) === t.activeClaimSha256);
    return {active,sha256:sha(raw),journal:hash(t),claim:t.activeClaimSha256};
  }
  let worker;
  const root = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  const evidence = inventory.carriers.map((old,i)=>{
    const role = i?'erp-api':'standalone';
    const build = inventory.readers[1].buildId;
    check(old.service === (i?'backend-api-'+sha(build).slice(0,48):'backend'));
    const row = rows.find(item=>item.Config.Labels['com.docker.compose.service'] === old.service);
    const {State:s,HostConfig:h} = row;
    const running = step==='api' || step==='worker' && i===0;
    check(digest(row.Id) && !ids.has(row.Id) && row.Image === (i?old.image:session.controlImage) &&
      s.ExitCode===0 && s.Error==='' && row.RestartCount===0 && running===s.Running &&
      [s.Paused,s.Restarting,s.Dead,s.OOMKilled,h.Privileged,h.AutoRemove,h.PublishAllPorts].every(v=>v===false) &&
      ['none','sabalanerp_app_network'].includes(h.NetworkMode) &&
      (h.PortBindings===null || same(h.PortBindings,{})) &&
      (running ? Object.values(row.NetworkSettings.Ports??{}).every(v=>v===null) :
        row.NetworkSettings.Ports===null || same(row.NetworkSettings.Ports,{})) &&
      same(h.RestartPolicy,{Name:'no',MaximumRetryCount:0}) &&
      0<Date.parse(s.StartedAt) && Date.parse(s.StartedAt)<=Date.now() &&
      (running ? s.Status==='running' && Number.isSafeInteger(s.Pid) && s.Pid>1 && s.FinishedAt==='0001-01-01T00:00:00Z' :
        s.Status==='exited' && s.Pid===0 && Date.parse(s.StartedAt)<Date.parse(s.FinishedAt) && Date.parse(s.FinishedAt)<=Date.now()));
    ids.add(row.Id);
    const dir = i?root+'/erp-api/'+sha(build):root;
    const current = terminal(dir,'deployment-runtime-native.json',role,running);
    const a = current.active;
    check(digest(a.previousSha256));
    const prior = terminal(dir,'deployment-runtime-history/'+a.previousSha256+'.json',role);
    check(prior.sha256 === a.previousSha256 && prior.journal === terminals[i] && prior.claim === old.activeClaimSha256 &&
      prior.active.guardian.bootId === a.guardian.bootId && same(a,{...prior.active,
        guardian:a.guardian,namespace:a.namespace,instanceId:a.instanceId,previousSha256:prior.sha256,
        ...(i?{workerSha256:worker.claim}:{})}));
    if(!i) worker=current;
    else check(prior.active.buildId===build && prior.active.workerSha256===inventory.priorWorker &&
      a.guardian.bootId===worker.active.guardian.bootId && same(a.connection,worker.active.connection) &&
      a.commandSha256===worker.active.commandSha256);
    return [row.Id,s.StartedAt,s.FinishedAt,prior.journal,current.claim,current.sha256];
  });
  check(Date.parse(evidence[0][1])<=Date.parse(evidence[1][1]) &&
    (step!==null || Date.parse(evidence[1][2])<=Date.parse(evidence[0][2])));
  return evidence;
}

// Measured separately by the owner and by the independent observer.
export function candidateStop(input,browsers) {
  const {session,rows,inventory}=input;
  const selected = inventory.carriers.map(old=>rows.find(row=>
    row.Config.Labels['com.docker.compose.service']===old.service));
  const step=selected[1].State.Running?'api':'worker';
  const claims=releasePair(input,step);
  const readers=selected.map(({Id,State},i)=>[Id,State.StartedAt,State.FinishedAt,State.Pid,claims[i][4]]);
  check(Array.isArray(browsers) && browsers.length===2);
  const browserFacts=['frontend','frontend-green'].map((name,i)=>{
    const row=browsers[i], s=row.State,h=row.HostConfig;
    check(digest(row.Id) && row.Name==='/sabalanerp-'+name+'-1' &&
      row.Config.Labels['com.docker.compose.service']===name && row.Config.Labels['com.docker.compose.project']==='sabalanerp' &&
      row.Config.Labels['com.docker.compose.oneoff']==='False' && /^sha256:[a-f0-9]{64}$/.test(row.Image) &&
      (!i ? row.Image===session.rollbackReleaseSet.frontend : true) &&
      s.ExitCode===0 && s.Error==='' && 0<Date.parse(s.StartedAt) && Date.parse(s.StartedAt)<=Date.now() &&
      h.RestartPolicy.Name==='unless-stopped' && h.RestartPolicy.MaximumRetryCount===0 &&
      [s.Paused,s.Restarting,s.Dead,s.OOMKilled,h.AutoRemove,h.Privileged].every(v=>v===false) &&
      (s.Running===true ? step==='api' && s.Status==='running' && Number.isSafeInteger(s.Pid) && s.Pid>1 && row.RestartCount===0 :
        s.Running===false && s.Status==='exited' && s.Pid===0 &&
        Date.parse(s.StartedAt)<Date.parse(s.FinishedAt) && Date.parse(s.FinishedAt)<=Date.now()));
    if(session.phase==='GATES_PASSED') check(s.Running===(step==='api') &&
      Date.parse(readers[1][1])<=Date.parse(s.StartedAt));
    return [row.Id,s.StartedAt,s.FinishedAt,s.Pid];
  });
  check(new Set([...readers,...browserFacts].map(([id])=>id)).size===4);
  return {format:'sabalan-candidate-stop/v1',deploymentId:session.deploymentId,targetCommit:session.targetCommit,
    phase:session.phase,step,readers,browsers:browserFacts};
}

export function candidateBrowsers(execute) {
  const rows=JSON.parse(execute('/usr/bin/docker',['--host=unix:///var/run/docker.sock',
    'inspect','--type=container','sabalanerp-frontend-1','sabalanerp-frontend-green-1']));
  return rows;
}

function fleet(options, snapshot, inventory, receipt) {
  const {readerCensus, requireNeverStartedReader, preservedReaderMounts, checkCreatedIdentity, registry} = options;
  const {pair, enrollment, base} = snapshot;
  const rows = readerCensus();
  check(rows.length === 2);
  const {session} = options.context;
  const stopping = options.stopSha256 !== undefined;
  const late = stopping || rows.some(row=>row.State.Status==='exited');
  const input = late ? {session, inventory, rows,
    terminals:unique(options.context.rows,'biometric-readers-drained').details.terminalClaims,
    read:options.readPrivateClaim, systemIdentifier:options.context.pin.systemIdentifier,
    databaseOid:options.context.pin.databaseOid} : null;
  const stop = stopping ? candidateStop(input, options.readBrowsers()) : null;
  if(stopping) check(hash(stop)===options.stopSha256);
  const closedPair = !stopping && late ? closedReleasePair(input) : null;
  const [worker, api] = inventory.carriers.map(old => {
    const row = rows.find(item => item.Config.Labels['com.docker.compose.service'] === old.service);
    const labels = row.Config.Labels;
    check(digest(row.Id) && row.Name === '/sabalanerp-' + old.service + '-1' &&
      row.Config.Image === row.Image && (late || (row.State.Status === 'created' &&
      row.State.StartedAt === '0001-01-01T00:00:00Z' && row.State.FinishedAt === row.State.StartedAt)) &&
      (stopping || row.State.Pid === 0 && row.State.Running === false) && row.RestartCount === 0 &&
      same(row.HostConfig.RestartPolicy,{Name:'no',MaximumRetryCount:0}) &&
      !row.Config.Env.some(line => /^(DEPLOYMENT_SMS_|DEPLOYMENT_LEASE_TOKEN=|SABALAN_DIRECT_TARGET=|DEPLOYMENT_ACCOUNTING_GRANT_SHA256=)/.test(line)) &&
      labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.oneoff'] === 'False' &&
      labels['com.docker.compose.image'] === row.Image && digest(labels['com.docker.compose.config-hash']) &&
      !Object.hasOwn(labels,'com.docker.compose.replace') && !row.HostConfig.Init && !row.HostConfig.PidMode &&
      !row.HostConfig.CapAdd?.length && !row.HostConfig.Devices?.length &&
      new Set(row.Config.Env.map(line => line.split('=',1)[0])).size === row.Config.Env.length &&
      row.Config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1') &&
      (late || requireNeverStartedReader(row) === undefined) && preservedReaderMounts(row,old,true) === undefined);
    return row;
  });
  const expected = enrollmentWorker(inventory, Date.parse(receipt.at));
  const replacing = worker.Id !== pair.workerId;
  check((!late || replacing) && (session.phase!=='GATES_PASSED' || late));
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
    check(['RELEASE_STARTED','GATES_PASSED'].includes(session.phase) && worker.Id !== api.Id &&
      inventory.carriers.every(row => row.id !== worker.Id) &&
      worker.Config.Env.includes('DEPLOYMENT_RELEASE_ID=' + session.releaseId) &&
      worker.Config.Env.includes('PERFORMANCE_RELEASE_COMMIT=' + commit) &&
      worker.Config.Env.includes('PERFORMANCE_RELEASE_BACKEND_IMAGE=' + session.controlImage));
    identity = Object.freeze({name:'sabalanerp-backend-1',service:'backend',image:worker.Image,
      configHash:labels['com.docker.compose.config-hash']});
  } else check(checkCreatedIdentity(rows, enrollment.stagedFleetSha256) === undefined);
  const stagedIds = [worker.Id,api.Id];
  verifyBiometricFleet(registry,base,stagedIds,rows);
  // Docker appends healthcheck logs while the two independent observations
  // are in flight. They are not identity. Preserve the health status, state,
  // mounts, configuration, networking and the complete signed claim binding.
  const stable=stopping?rows.map(row=>{
    const {Health,...state}=row.State;
    return {...row,State:Health ? {...state,Health:{Status:Health.Status}} : row.State};
  }):rows;
  return {stagedIds, fingerprint:hash(stable), identity, closedPair, stop};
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
      const releaseBeat = session.phase==='GATES_PASSED' ? rows.at(-3) : rows.at(-1);
      check(live.identity ? same(ack,{step:'created',createdId:live.stagedIds[0],heartbeat:releaseBeat.hash}) : ack === null);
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
  const {stagedIds,closedPair,stop} = live;
  if (stop) return freeze({inventory,inventorySha256,stagedIds,workerReference,enrollment,staged,evidence,
    stopSha256:hash(stop),recoveryReference:receipt.details.recoveryReference,decisionSha256:staged.decision,
    gateDecisionSha256:source.decisions[0],definitionSha256:source.definitionSha256,recheck,recheckArchive});
  const facts = inventory.carriers.map(({service},i) => [service,stagedIds[i],true,
    closedPair ? closedPair[i][2] : '0001-01-01T00:00:00Z']);
  const prior = {decision:source.decisions[0],reference:workerReference,facts,inventorySha256,
    definitionSha256:source.definitionSha256,reason:closedPair ? 'ERP_CANDIDATE_PAIR_CLOSED' :
      'BIOMETRIC_ENROLLMENT_PAIR_CREATED_HOLD',...(closedPair ? {closedPair} : {})};
  return freeze({...structuredClone({inventory,inventorySha256,stagedIds,prior,workerReference,enrollment,staged,evidence}),
    recoveryReference:receipt.details.recoveryReference, decisionSha256:staged.decision,
    gateDecisionSha256:prior.decision,definitionSha256:source.definitionSha256,recheck,recheckArchive});
}
