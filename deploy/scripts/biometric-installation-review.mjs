import {bindReaderRecovery} from './biometric-reader-recovery-pin.mjs';
import {issueAutomaticInstallation,issueEnrollment} from './biometric-installation-issuer.mjs';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {fileURLToPath} from 'node:url';
import {recoveryPolicy} from './biometric-recovery-issuer-policy.mjs';
import {installationReviewInputs, independentDrainIntent,journal} from './biometric-registry-issuer-validation.mjs';

const file = obj => Buffer.from(JSON.stringify(obj)+'\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const hash = obj => sha(JSON.stringify(obj));
const failure = () => new Error('BIOMETRIC_INSTALLATION_REVIEW_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function extendedObservation(command) {
  return command === 'installation-drain-check' || command === 'installation-drain' ||
    ['installation-drained','installation-drain-recover','installation-prepare','installation-stage','installation-initialize',
        'early-rollback-carriers','enrolled-rollback-carriers'].includes(command);
}

// Only the independently authenticated administrator relay may own this
// private pipe. Never connect it to the checkpoint account or forced command.
async function observe(challenge,until) {
  const input = process.stdin;
  check(!input.isTTY && !process.stdout.isTTY);
  const chunks = [];
  let length = 0;
  const sampleMs = extendedObservation(challenge.command) ? 64000 : 12000;
  const timer = setTimeout(()=>input.destroy(failure()),Math.max(1,Math.min(sampleMs,until-Date.now())));
  try {
    process.stdout.write(file(challenge));
    for await (const chunk of input.iterator({destroyOnReturn:false})) {
      length += chunk.length;
      check(length <= 34*1024**2 && Buffer.isBuffer(chunk));
      chunks.push(chunk);
      if (chunk.includes(10)) break;
    }
  } finally { clearTimeout(timer); }
  const bytes = Buffer.concat(chunks);
  const reply = JSON.parse(bytes.toString('utf8'));
  const {source,deployment,readback,...identity} = reply;
  check(bytes.equals(file(reply)) && same(identity,{...challenge,format:'sabalan-biometric-observation/v1'}));
  return {source,deployment,readback};
}

function write(path,bytes) {
  const fd = fs.openSync(path,'wx',0o400);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

function evidence(inputs, challenge, reply, started) {
  const {mandate:m,recovery,deadline,requestSha256,gateUntil,gateDecisionSha256,drainDecisionSha256} = inputs;
  const {operationId,command,kind} = challenge;
  const {source,deployment,readback} = reply;
  const preflight = command === 'installation-preflight';
  const recovering = command === 'installation-drain-recover';
  const reader = recovering || ['installation-inventory','installation-drain-check','installation-drain','installation-drained'].includes(command);
  const sourceBytes = file(source);
  const records = new Map([['source.json',sourceBytes]]);
  const {manifest,sessionPath,approvalSha256,maintenanceSha256} = m;
  const policy = {format:'sabalan-biometric-review-policy/v1',target:'production',kind,operationId,command,
    validFrom:started,validUntil:Math.min(deadline,m.validUntil,gateUntil ?? deadline),
    requestSha256,sourceSha256:sha(sourceBytes),manifest,recoveryHandoff:hash(manifest),
    sessionPath,approvalSha256,maintenanceSha256,rollbackReleaseSetSha256:preflight ? null : m.rollbackReleaseSetSha256,
    registryJournalSha256:null,deploymentJournalSha256:null};
  check(reader || readback === null);
  if (preflight) {
    check(deployment === null);
    return {policy,records};
  }
  check(typeof deployment === 'string' && Buffer.byteLength(deployment) <= 16*1024**2 &&
    ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier'].every(k=>source.cut[k] === m[k]));
  records.set('deployment.jsonl',Buffer.from(deployment));
  policy.deploymentJournalSha256 = sha(deployment);
  policy.inventorySha256 = source.inventorySha256;
  check(m.rollbackInventory === source.rollbackInventory);
  policy.rollbackInventory = m.rollbackInventory;
  if (reader) {
    const bytes = file(readback);
    records.set('readback.json',bytes);
    Object.assign(policy,{observedAt:source.observedAt,readBackAt:readback.observedAt,independentReadback:sha(bytes)});
  }
  if (command === 'installation-inventory') return {policy,records};

  // The recovery custodian measures the definition and restore independently.
  // Never synthesize recovery readiness from the observer or transfer account.
  const e = command === 'installation-drain-check'
    ? bindReaderRecovery(recovery.readerRecovery,policy.inventorySha256,source.readerRecovery.workerDefinitionSha256)
    : recovery.readerRecovery;
  check(recovery.format === 'sabalan-biometric-installation-recovery/v1' &&
    recovery.approvalSha256 === approvalSha256 && recovery.maintenanceSha256 === maintenanceSha256 &&
    e.executorSha256 === manifest.earlyRecovery && e.inventorySha256 === policy.inventorySha256 &&
    e.rollbackInventory === policy.rollbackInventory && /^[a-f0-9]{64}$/.test(e.workerDefinitionSha256));
  Object.assign(policy,{readerRecoveryExecutorSha256:e.executorSha256,readerReadbackSha256:e.readbackSha256,
    readerRestoreSha256:e.restoreSha256,workerDefinitionSha256:e.workerDefinitionSha256,recoveryReadySha256:hash(e)});
  if (reader) {
    check(same(e,source.readerRecovery));
    Object.assign(policy,{heartbeat:source.heartbeat,executorSha256:m.executorSha256});
    if (recovering) {
      const inventory = journal(Buffer.from(deployment)).find(r=>r.event==='biometric-reader-inventory').details.inventory;
      const {fields,intent} = recoveryPolicy(inputs,policy,source,inventory);
      Object.assign(policy,fields);
      if (intent) records.set('intent.json',intent);
    } else if (command === 'installation-drained') {
      const {intent,drainOperationId} = inputs.drain;
      records.set('intent.json',file(intent));
      Object.assign(policy,{drainOperationId,drainDecisionSha256,drainIntentSha256:sha(file(intent)),
        terminalClaims:source.descendants.map(({service})=>hash(source.fleet.find(item=>item.service===service).claim)),
        descendantClosureSha256:hash(source.descendants),sqlQuietSha256:hash(source.sqlQuiet),
        remainingDescendants:0,remainingSessions:0,preparedTransactions:0});
    } else {
      policy.unknownCount = 0;
      if (command === 'installation-drain') policy.drainIntentSha256 = sha(independentDrainIntent(source,deployment,policy));
    }
  } else {
    const {legacy,initialMemberSha256} = recovery;
    const {closureSha256} = source;
    let members = {};
    if (command === 'installation-initialize') {
      members = inputs.measure(source);
      Object.assign(policy,inputs.initialization,{gateDecisionSha256});
      if (kind === 'installation' || kind === 'initial') {
        policy.installation = {cut:source.installation.cut,...legacy,heartbeat:source.heartbeat};
        if (kind === 'initial') policy.installationRequestSha256 = source.localFiles[operationId+'-installation.json'];
      }
      if (kind === 'initial' || kind === 'installation-completion') {
        const registry = Buffer.from(source.registryJournal);
        records.set('registry.jsonl',registry);
        policy.registryJournalSha256 = sha(registry);
      }
    }
    const restore = file({format:'sabalan-biometric-restore-readiness/v1',operationId,requestSha256,legacy,
      initialMemberSha256,closureSha256,readerRecovery:e,recoveryHandoff:policy.recoveryHandoff,members,
      ...(kind === 'installation-completion' ? {independentReadback:hash({members,completed:source.completed,
        sourceSha256:policy.sourceSha256})} : {})});
    records.set('restore.json',restore);
    Object.assign(policy,{legacy,closureSha256,restoreSha256:sha(restore)});
    if (kind === 'early-return') {
      const {independentAdmission,phases} = m.earlyAuthorization;
      check(same(phases,['MUTATION_STARTED']) && source.cut.phase === phases[0]);
      Object.assign(policy,{...inputs.stage,independentAdmission,phase:source.cut.phase});
    }
    if (kind === 'enrolled-return') {
      const {independentAdmission,phases} = m.returnAuthorization;
      check(Array.isArray(phases) && phases.includes(source.cut.phase) && typeof source.registryJournal === 'string');
      const registry = Buffer.from(source.registryJournal);
      records.set('registry.jsonl',registry);
      Object.assign(policy,{...inputs.stage,registryJournalSha256:sha(registry),independentAdmission,phase:source.cut.phase});
    }
    if (kind === 'installation-staged') Object.assign(policy,{gateDecisionSha256,
      stagedFleetSha256:hash(source.fleet.map(({container,service,image,buildId})=>[container,service,image,buildId])
        .sort(([a],[b])=>a<b?-1:a>b?1:0))});
  }
  return {policy,records};
}

export async function collectInstallationReview(operationId,command,kind) {
  const inputs = installationReviewInputs(operationId,command,kind);
  const {mandate:m,root} = inputs;
  const started = Date.now();
  // Both independent samples must still finish within the original grant and lease.
  // Preparation also reads the complete encrypted checkpoint under the same lock.
  const reviewMs = command === 'installation-prepare' ? 264000 : extendedObservation(command) ? 144000 : 24000;
  const until = Math.min(started+reviewMs,m.validUntil-30000,inputs.deadline-30000,
    (inputs.gateUntil ?? inputs.deadline)-30000);
  function current() {
    inputs.current();
    if (kind === 'enrolled-return' || kind === 'early-return') {
      const grant = kind === 'early-return' ? m.earlyAuthorization : m.returnAuthorization;
      if (kind === 'early-return') check(grant.independentAdmission !== m.returnAuthorization.independentAdmission);
      check(grant?.approved === true && typeof grant.independentAdmission === 'string' &&
        /^[a-f0-9]{64}$/.test(grant.independentAdmission) && grant.independentAdmission !== m.approvalSha256);
    }
    check(m.format === 'sabalan-biometric-installation-mandate/v1' && m.target === 'production' &&
      m.approved === true && Array.isArray(m.commands) && m.commands.includes(command) &&
      [m.validFrom,m.validUntil,inputs.deadline].every(Number.isSafeInteger) &&
      m.validFrom <= started && Date.now() >= started && Date.now() < until &&
      Math.min(inputs.deadline,m.validUntil) > Date.now()+30000);
  }
  current();
  const challenge = {format:'sabalan-biometric-observe/v1',operationId,command,kind,nonce:randomBytes(32).toString('hex')};
  const reply = await observe(challenge,until);
  current();
  if (command === 'installation-prepare') {
    const {measureLegacyArchive} = await import('./biometric-legacy-archive.mjs');
    const {source} = reply;
    check(inputs.recovery.legacy === null && source.cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
      source.checkpointSha256 === source.legacyCheckpoint && source.rollbackInventory === m.rollbackInventory &&
      ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier'].every(k=>source.cut[k] === m[k]));
    const {deploymentId,releaseId,targetCommit,databaseOid,systemIdentifier,rollbackReleaseSetSha256,rollbackInventory} = m;
    const {checkpointSha256,canonicalMetadataSha256} = source;
    const legacy = measureLegacyArchive({deploymentId,releaseId,targetCommit,databaseOid,systemIdentifier,
      rollbackReleaseSetSha256,rollbackInventory,checkpointSha256,canonicalMetadataSha256});
    current();
    check(legacy.legacyCheckpoint === checkpointSha256 && legacy.rollbackInventory === rollbackInventory &&
      /^[a-f0-9]{64}$/.test(legacy.independentReadback) && legacy.independentReadback !== checkpointSha256);
    inputs.recovery = {...inputs.recovery,legacy};
  }
  const {policy,records} = evidence(inputs,challenge,reply,started);
  const prefix = root+'/'+kind+'.';
  if (!['installation-staged','initial','installation-completion'].includes(kind)) fs.mkdirSync(root,{mode:0o700});
  records.set('policy.json',file(policy));
  write(prefix+'decision.json.automatic',file(challenge));
  for (const [name,bytes] of records) write(prefix+name,bytes);
  current();
  const intent = command === 'installation-drain' ? independentDrainIntent(reply.source,reply.deployment,policy) : null;
  return {current,intent,readerCustodySha256:inputs.readerCustodySha256,policySha256:sha(file(policy)),requestSha256:inputs.requestSha256,async recheck() {
    current();
    const latest = await observe({...challenge,nonce:randomBytes(32).toString('hex')},until);
    check(file(latest).equals(file(reply)));
    current();
  }};
}

export async function reviewInstallation(operationId,command,kind) {
  try {
    if (command === 'verify-enrollment') return await issueEnrollment(operationId,kind);
    if (command === 'register-pc03') {
      const {reviewPc03} = await import('./biometric-pc03-review.mjs');
      return await reviewPc03(operationId,kind);
    }
    await issueAutomaticInstallation(operationId,command,kind);
  } catch { throw failure(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    check(process.argv.length === 5);
    await reviewInstallation(...process.argv.slice(2));
  } catch { process.exitCode = 1; } finally { process.stdin.destroy(); }
}
