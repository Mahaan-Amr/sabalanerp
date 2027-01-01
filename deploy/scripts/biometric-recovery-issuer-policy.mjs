// Projection only. The independent owner supplies the pinned mandate, native
// observations and archived predecessors. This module never signs or publishes.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {nativeReaderBytes} from './biometric-reader-recovery-pin.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const file = value => Buffer.from(JSON.stringify(value)+'\n');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function check(ok) { if (!ok) throw new Error('BIOMETRIC_READER_RECOVERY_UNPROVEN'); }

export function recoveryIndex(r) {
  check(r.command === 'installation-drain-recover' && r.phase === 'TRAFFIC_BLOCKED' &&
    r.installation === null && digest(r.heartbeat) && !Object.hasOwn(r,'closureSha256'));
  if (r.kind === 'installation-gate') {
    check(!Object.hasOwn(r,'stage') && !Object.hasOwn(r,'index'));
    return 0;
  }
  check(r.kind === 'reader-recovery-step');
  if (r.stage === 'intent') {
    check(r.index === -1 && r.exited === null);
    return 1;
  }
  check(['before','after'].includes(r.stage) && Number.isSafeInteger(r.index) &&
    r.index >= 0 && r.index < 2 && digest(r.exited?.id));
  return 2 + 2*r.index + Number(r.stage === 'after');
}

export function verifyRecoveryAuthority(m, source) {
  const executor = m.manifest.earlyRecovery;
  check(m.approved === true && m.target === 'production' && m.commands.includes('installation-drain-recover') &&
    m.commands.includes('installation-drain') && m.commands.includes('early-rollback-carriers') &&
    [executor,m.approvalSha256].every(digest) && m.executorSha256 === executor &&
    same(m.readerRecoveryAuthorization,{approved:true,independentAdmission:m.approvalSha256,
      executorSha256:executor,rebindWriterSha256:executor}) &&
    source.recoveryExecutorSha256 === executor && source.rebindWriterSha256 === executor &&
    source.executorSha256 === executor && source.maintenance === 'closed');
}

// Each terminal digest was witnessed on both hosts. Historical signatures
// establish reader identity only and can never authorize a new restart.
const incidents = [
  {operation:'deploy-20261231T050600Z-d139480a77c299a1-release',version:'d139480a/v1',
    active:'c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80',
    drain:'eaa9dfc8523039c943b1cbd8790d1fb2a1269d69cbab50511670f666354dfea1',
    terminal:'e146595c1c5d73c4b8d89b6ed95d55d29bc2b7bf174e8605324ad8cfc1a1253e'},
  {operation:'deploy-20261231T143120Z-97df0e26fe8a89d4-release',version:'97df0e26/v2',
    active:'ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4',
    drain:'28d3739414414d709413233f2763165841927447810aa54ef23f1af6c6e82902',
    terminal:'56c4ec1c719c83e81c8329ade3641ff845a9c9d65a2e9d952e92d54285cca3ca'},
  {operation:'deploy-20261231T154110Z-1142f1e51ce511e9-release',version:'1142f1e5/v3',
    active:'c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983',
    drain:'682bc41a80f1d6a777c0f055d0920a6b24c0e26db23b426c4e50c28aa4740370',
    terminal:'420cd92efa62e93635da083dfc465a0990745073214bdadb78a2fb535ebc597c'},
  {operation:'deploy-20270101T081452Z-191cda32c41d2dc5-release',version:'191cda32/v1',
    active:'7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285',
    drain:'4a0d77a67a5d34fd5eb906e92ab7bac0da89dcb67dde6302bf9b229a2114e892',
    terminal:'ec4cd8cd05efd520878235056aff4a4716fbc1cf641127ac62654be8c5f8f11c'},
  {operation:'deploy-20270101T101925Z-514d71217cdc32e3-release',version:'514d7121/v1',
    active:'1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80',
    drain:'0e59ce51e12f12306fc0cc59a105ef7a61f5d74602b2f0949101dfb3884e6db1',
    terminal:'38998f8722934d3a3fb27cc3ebf8dc0ae780254d6309803dede508062f7b9520'},
  {operation:'deploy-20270101T171333Z-6fde8136fa61a280-release',version:'6fde8136/v1',
    active:'3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb',
    drain:'8c85c307b5d9e9c23892a9e8f72c4d9ad0fca66efc19136732733f960e69e057',
    terminal:'cfacf9adf76edb77fcd11f7299c3414716b6c9ee2522b569b2bff22a75da8394'},
  {operation:'deploy-20270101T190524Z-6436688f369b331a-release',version:'6436688f/v1',
    active:'2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa',
    drain:'eef819f45e6221a937fcd5a87c4f7c2ebee3831ae10eabb5dc6157d2f8c7b4cd',
    terminal:'32883716b2fd7964e43e01232d075fe08549b9a8ed77f81718aa590e66c78382'}
];

function originalApi({container,service,image,claim}) {
  return service==='backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54' &&
    container==='54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c' &&
    image==='sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13' &&
    claim.commit==='0607764cfee13baed3ee7638acd966e5e711daaf';
}

// The concrete issuer supplies root-only, stable bytes under its storage lock.
// Verify every statement and both contemporaneous measurements against the
// witnessed terminal, including the single-key rule from v2 onward.
export function verifyIncidentChain({operation,version,drain,terminal},read) {
  let prior=drain, last, key, initial, sample;
  for (const action of ['intent','start-worker-once','bind-start-api-once','pair-observed']) {
    const raw=read(operation,action+'.signed');
    const ticket=JSON.parse(raw), s=ticket.statement;
    check(raw.equals(file(ticket)) && s.deploymentId===operation && s.action===action &&
      s.format==='sabalan-incident-pair-return/'+version && s.prior===prior &&
      Number.isSafeInteger(s.issued) && s.until===s.issued+180000 && (!last || last.issued<s.issued));
    key ??= ticket.public;
    check(version==='d139480a/v1' || key===ticket.public);
    const pub=createPublicKey({key:Buffer.from(ticket.public,'base64'),type:'spki',format:'der'});
    check(pub.asymmetricKeyType==='ed25519' && verify(null,file(s),pub,Buffer.from(ticket.signature,'base64')));
    const bytes=read(operation,action+'.measurements');
    check(sha(bytes)===s.evidence);
    const pair=JSON.parse(bytes);
    check(Array.isArray(pair) && pair.length===2 && pair.every((row,i)=>row.index===i && row.stage===action &&
      row.nonce===s.nonce && Number.isSafeInteger(row.time) && row.time<=s.issued && s.issued-row.time<120000) &&
      pair[0].time<pair[1].time && same(pair[0].sample,pair[1].sample));
    sample=pair[0].sample;
    if (!last) initial=sample;
    prior=sha(raw);
    last=s;
  }
  check(prior===terminal && sample.granted===true && sample.grant===last.grant &&
    sample.journal===last.journal && sample.oldSessions===0 && sample.workerSessions===true &&
    sample.apiProbe==='closed');
  const {liveApi:api,liveWorker:worker}=sample;
  for (const [row,container,image,role,previous] of [
    [worker,last.workerContainer,last.workerImage,'standalone',last.workerTerminal],
    [api,last.api,last.image,'erp-api',last.claim]]) {
    check(row.container===container && row.image===image && row.claim.role===role &&
      row.claim.phase==='ACTIVE' && row.claim.previousSha256===previous &&
      sha(nativeReaderBytes(row.claim))===row.pin);
  }
  check(api.claim.workerSha256===worker.pin);
  return {api,worker,initial};
}

// A new signature links two observed lifetimes only if both quiet terminal
// records reconstruct the exact preceding active claims.
export function verifyIncidentSuccessor(operation,previous,pair) {
  const {initial}=pair;
  check(initial.deploymentId===operation && initial.worker===previous.worker.pin &&
    initial.closure.event==='biometric-readers-drained' && initial.closure.deploymentId===operation &&
    initial.closure.details.inventorySha256===initial.drainIntent.inventorySha256 &&
    initial.inventory.carriers.length===2 &&
    same(initial.drainIntent.order,[previous.api.container,previous.worker.container]));
  for (const [i,role] of ['worker','api'].entries()) {
    const before=previous[role], current=pair[role], carrier=initial.inventory.carriers[i];
    const closed=i===0 ? initial.workerTerminal : initial.terminal;
    const {activeClaimSha256,databaseQuiet,nativeReaped,nativeStatus,stoppedBySignal,...active}=closed;
    check(before.pin!==current.pin && before.container===current.container && before.image===current.image &&
      carrier.id===before.container && carrier.image===before.image && carrier.activeClaimSha256===before.pin &&
      closed.phase==='QUIESCENT' && activeClaimSha256===before.pin && databaseQuiet===true &&
      nativeReaped===true && nativeStatus===0 && typeof stoppedBySignal==='boolean' &&
      same({...active,phase:'ACTIVE'},before.claim) &&
      current.claim.previousSha256===sha(nativeReaderBytes(closed)));
  }
}

export function verifiedClosedPair(item,worker,linkedWorker,read) {
  if (!originalApi(item) || item.restartCount!==0 || item.error!=='') return false;
  const index=incidents.findIndex(row=>row.active===item.claimSha256);
  check(index>=0);
  let previous;
  for (const incident of incidents.slice(0,index+1)) {
    const pair=verifyIncidentChain(incident,read);
    check(pair.api.pin===incident.active);
    if (previous) verifyIncidentSuccessor(incident.operation,previous,pair);
    previous=pair;
  }
  const {api,worker:observed}=previous;
  check(item.startedAt===api.time && api.pin===item.claimSha256 && same(api.claim,item.claim) &&
    api.container===item.container && api.image===item.image && linkedWorker===observed.pin &&
    worker.container===observed.container && worker.image===observed.image &&
    worker.claimSha256===observed.pin && same(worker.claim,observed.claim) &&
    worker.startedAt===observed.time && Number.isFinite(Date.parse(observed.time)));
  return true;
}

export function verifyClosedApiReturn(r, prior, terminal, item, workerSha256) {
  const {container,image,service,claim,claimSha256} = item;
  const {heartbeat,inventorySha256,recoveryIntentSha256} = r;
  check(r.kind==='reader-recovery-step' && r.command==='installation-drain-recover' &&
    r.phase==='TRAFFIC_BLOCKED' && r.stage==='after' && r.exited.id===container &&
    [heartbeat,inventorySha256,recoveryIntentSha256,workerSha256,claimSha256].every(digest) &&
    inventorySha256===prior.inventorySha256 && terminal.container===container &&
    terminal.status==='exited' && terminal.claim.phase==='QUIESCENT' &&
    terminal.claimSha256===sha(nativeReaderBytes(terminal.claim)) &&
    incidents.some(row=>row.active===terminal.claim.activeClaimSha256) &&
    prior.inventory.carriers.some(c=>c.id===container && c.image===image && c.service===service &&
      c.health==='maintenance-closed' && c.activeClaimSha256===terminal.claim.activeClaimSha256) &&
    originalApi(item) &&
    item.health==='maintenance-closed' && item.restartCount===0 && item.error==='' &&
    Date.parse(item.startedAt)>Date.parse(terminal.finishedAt) &&
    claim.phase==='ACTIVE' &&
    claim.workerSha256===workerSha256 && claim.previousSha256===terminal.claimSha256 &&
    claimSha256===sha(nativeReaderBytes(claim)) &&
    same(item.maintenanceClosure,{status:503,bodySha256:sha('{"ready":false}'),heartbeat,
      inventorySha256,recoveryIntentSha256,previousSha256:terminal.claimSha256,workerSha256,claimSha256,
      grantSha256:sha(file({container,format:'sabalan-api-rebind/v1',image,service,workerSha256}))}));
}

export function recoveryPolicy(inputs, policy, source, inventory) {
  const {request:r, mandate, history, gate, drain, drainDecisionSha256} = inputs;
  const position = recoveryIndex(r);
  verifyRecoveryAuthority(mandate,source);
  check(history.length === position && inventory.carriers.length === 2 &&
    inventory.carriers[0].service === 'backend' && inventory.carriers[1].service.startsWith('backend-api-') &&
    hash(inventory) === policy.inventorySha256 && source.heartbeat === r.heartbeat &&
    policy.command === r.command && policy.kind === r.kind && source.unknownReaders.length === 0);
  const {intent,drainOperationId} = drain;
  const drainIntentSha256 = sha(file(intent));
  check(source.drainIntentSha256 === drainIntentSha256);
  const common = {drainOperationId,drainDecisionSha256,drainIntentSha256,unknownCount:0,
    recoveryExecutorSha256:source.recoveryExecutorSha256,rebindWriterSha256:source.rebindWriterSha256};
  const [worker,api] = inventory.carriers;
  const byId = id => {
    const items = source.fleet.filter(item=>item.container===id);
    check(items.length === 1);
    return items[0];
  };
  const stopped = [api.id,worker.id].filter(id=>byId(id).status === 'exited');
  if (!position) {
    check(stopped.length && stopped[0] === api.id && source.recoveryIntentSha256 === null);
    const terminalClaims = stopped.map(id=>hash(JSON.parse(nativeReaderBytes(byId(id).claim))));
    const finished = stopped.map(id=>Date.parse(byId(id).finishedAt));
    return {intent:file(intent),fields:{...common,stopped,finished,terminalClaims,
      descendantClosureSha256:hash(source.descendants),sqlQuietSha256:hash(source.sqlQuiet),
      remainingDescendants:0,remainingSessions:0,preparedTransactions:0}};
  }
  check(gate.operationId === r.gateOperationId && gate.operationId === history[0].operationId &&
    gate.drainIntentSha256 === drainIntentSha256 && gate.heartbeat === r.heartbeat &&
    gate.inventorySha256 === policy.inventorySha256 && gate.recoveryReadySha256 === policy.recoveryReadySha256);
  const {deploymentId, releaseId, targetCommit, heartbeat, maintenanceSha256} = r;
  const {inventorySha256, rollbackInventory, recoveryReadySha256, recoveryHandoff, independentReadback} = gate;
  const order = [worker.id,api.id].filter(id=>gate.stopped.includes(id));
  const bytes = file({format:'sabalan-biometric-reader-recovery-intent/v1',deploymentId,releaseId,targetCommit,
    heartbeat,maintenanceSha256,inventorySha256,rollbackInventory,drainIntentSha256,recoveryReadySha256,
    recoveryHandoff,independentReadback,order});
  const {stage,index,previousReadback,recoveryIntentSha256} = r;
  check(sha(bytes) === recoveryIntentSha256 && source.recoveryIntentSha256 === (stage==='intent'?null:recoveryIntentSha256));
  const fields = {...common,history,stage,index,previousReadback,recoveryIntentSha256,remaining:stopped,
    workerSha256:source.priorWorker,carrier:r.exited};
  if (stage !== 'intent') {
    const id = order[index], item = byId(id);
    check(id === r.exited.id);
    if (stage === 'after') {
      check(item.running === true && item.status === 'running' && item.health === inventory.carriers.find(c=>c.id===id).health &&
        (item.health === 'healthy' || (id === api.id && item.health === 'maintenance-closed' &&
          item.maintenanceClosure?.status === 503)));
      fields.carrier = {...inventory.carriers.find(c=>c.id===id),health:item.health,
        activeClaimSha256:item.claimSha256,instanceSha256:hash([item.pid,item.startedAt,item.restartCount]),
        lifetimeSha256:hash([item.startedAt,item.restartCount])};
    } else if (id === api.id && gate.stopped.includes(worker.id)) {
      const {service,image} = api;
      const workerSha256 = source.priorWorker;
      check(digest(workerSha256) && workerSha256 !== inventory.priorWorker && r.rebindWorkerSha256 === workerSha256 &&
        !Object.hasOwn(source,'rebindGrantSha256'));
      fields.rebindGrantSha256 = sha(file({container:id,format:'sabalan-api-rebind/v1',image,service,workerSha256}));
    }
  }
  check(Object.hasOwn(fields,'rebindGrantSha256') === Object.hasOwn(r,'rebindWorkerSha256'));
  return {fields,intent:stage==='intent'?null:bytes};
}
