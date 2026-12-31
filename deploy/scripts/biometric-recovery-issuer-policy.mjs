// Projection only. The independent owner supplies the pinned mandate, native
// observations and archived predecessors. This module never signs or publishes.
import {createHash} from 'node:crypto';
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

export function verifyClosedApiReturn(r, prior, terminal, item, workerSha256) {
  const {container,image,service,claim,claimSha256} = item;
  const {heartbeat,inventorySha256,recoveryIntentSha256} = r;
  check(r.kind==='reader-recovery-step' && r.command==='installation-drain-recover' &&
    r.phase==='TRAFFIC_BLOCKED' && r.stage==='after' && r.exited.id===container &&
    [heartbeat,inventorySha256,recoveryIntentSha256,workerSha256,claimSha256].every(digest) &&
    inventorySha256===prior.inventorySha256 && terminal.container===container &&
    terminal.status==='exited' && terminal.claim.phase==='QUIESCENT' &&
    terminal.claimSha256===sha(nativeReaderBytes(terminal.claim)) &&
    terminal.claim.activeClaimSha256==='c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80' &&
    prior.inventory.carriers.some(c=>c.id===container && c.image===image && c.service===service &&
      c.health==='maintenance-closed' && c.activeClaimSha256===terminal.claim.activeClaimSha256) &&
    service==='backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54' &&
    container==='54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c' &&
    image==='sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13' &&
    item.health==='maintenance-closed' && item.restartCount===0 && item.error==='' &&
    Date.parse(item.startedAt)>Date.parse(terminal.finishedAt) &&
    claim.commit==='0607764cfee13baed3ee7638acd966e5e711daaf' && claim.phase==='ACTIVE' &&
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
