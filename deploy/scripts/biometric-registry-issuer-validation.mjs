import {archivedReaderRecovery,nativeReaderBytes,verifyApiReturn} from './biometric-reader-recovery-pin.mjs';
/**
 * Independent backup owner only. A successful comparison grants no authority.
 * No signing, response construction, private key access, CLI or caller-supplied policy.
 */
import fs from 'node:fs';
import { recoveryIndex, verifyRecoveryAuthority, verifyClosedApiReturn } from './biometric-recovery-issuer-policy.mjs';
import { readerProposal } from './biometric-reader-proposal.mjs';
import { verifyRebindEvidence } from './biometric-rebind-evidence.mjs';
import {checkPc03Members, verifyPc03Journal, verifyPc03Decision} from './biometric-pc03.mjs';
import {generationOneBoundary, completedEnrollmentCheckpoint} from './erp-generation-one-boundary.mjs';
import {verifyEnrollmentFleet, verifyRegistrationFleet} from './erp-enrollment-fleet.mjs';
import {enrolledCut,enrollmentWorker} from './erp-enrolled-cut.mjs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { verifyIndependentWorkerMember } from './erp-worker-independent-member.mjs';
import { admissionHistoryVerifier } from './biometric-registry-review.mjs';

const storage = '/srv/sabalanerp-recovery/checkpoints';
const incoming = storage + '/biometric-registry';
const custody = '/run/sabalan-biometric-review';
const lock = '/run/lock/sabalan-backup-storage.lock';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
function check(ok) {
  if (!ok) throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN');
}

export {storageLock,directory,read,json,journal,gateCompletion,priorStagedFleet,compareWorkerBytes,priorGate};

function storageLock() {
  check(process.platform === 'linux' && process.geteuid() === 0);
  const a = fs.lstatSync(lock, {bigint: true});
  const b = fs.fstatSync(9, {bigint: true});
  check(fs.realpathSync(lock) === lock && a.isFile() && a.uid === 0n && a.nlink === 1n &&
    !(a.mode & 0o022n) && a.dev === b.dev && a.ino === b.ino &&
    fs.readFileSync('/proc/self/fdinfo/9', 'utf8').split('\n').some(line =>
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[a-f0-9]+:[a-f0-9]+:\d+\s+0\s+EOF$/.test(line) &&
      line.endsWith(':' + a.ino + ' 0 EOF')));
  return [a.dev, a.ino];
}

function directory(name, uid) {
  const stat = fs.lstatSync(name);
  check(stat.isDirectory() && fs.realpathSync(name) === name && stat.uid === uid && (stat.mode & 0o7777) === 0o700);
  return stat;
}

// Requests and archives are writable by the transfer account. Never load code,
// approval, policy or expected digests from that account's tree.
function read(file, uid, mode, limit, allowEmptyUpload = false) {
  const stat = fs.lstatSync(file, {bigint: true});
  check(stat.isFile() && stat.uid === BigInt(uid) && stat.nlink === 1n &&
    (stat.mode & 0o7777n) === BigInt(mode) && (stat.size > 0n || (allowEmptyUpload &&
      (file.endsWith('.sabrec.uploading') || file.endsWith('-evidence.json.uploading')))) && stat.size <= BigInt(limit) &&
    fs.realpathSync(file) === file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const stable = s => s.dev === stat.dev && s.ino === stat.ino && s.ctimeNs === stat.ctimeNs && s.size === stat.size;
  try {
    check(stable(fs.fstatSync(fd, {bigint: true})));
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      check(count > 0);
      offset += count;
    }
    check(stable(fs.fstatSync(fd, {bigint: true})) && stable(fs.lstatSync(file, {bigint: true})));
    return bytes;
  } finally { fs.closeSync(fd); }
}

function json(bytes) {
  const value = JSON.parse(bytes.toString('utf8'));
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    bytes.equals(Buffer.from(JSON.stringify(value) + '\n')));
  return value;
}

function journal(bytes) {
  check(bytes.at(-1) === 10);
  let previousHash = null;
  return bytes.toString('utf8').slice(0, -1).split('\n').map((line, index) => {
    const row = json(Buffer.from(line + '\n'));
    const {hash, ...unsigned} = row;
    check(row.sequence === index + 1 && row.previousHash === previousHash && sha(JSON.stringify(unsigned)) === hash);
    previousHash = hash;
    return row;
  });
}

function checkEnvelope(bytes) {
  check(bytes.subarray(0, 8).equals(Buffer.from('SABREC01')));
  const length = bytes.readUInt32BE(8);
  check(length > 0 && length <= 16384 && 12 + length + 16 < bytes.length);
  const header = JSON.parse(bytes.subarray(12, 12 + length).toString('utf8'));
  check(header.format === 'sabalan-recovery' && header.version === 2 && header.cipher === 'aes-256-gcm' &&
    header.keyWrapping === 'multi-recipient-v1' && Array.isArray(header.recipients) &&
    same(header.recipients.map(r => [r.keyId, r.algorithm]), [
      ['local-rollback', 'scrypt-aes-256-gcm'], ['remote-recovery', 'rsa-oaep-sha256'],
    ]));
}

// The original pre-mutation reference remains authoritative for the historical
// cut. A rollback may serve a newer generation but cannot rewind the registry.
function checkBoundary(r, rows) {
  const first = rows[0], tail = rows.at(-1);
  const initial = first.details.protectedConfiguration;
  check(rows.every(row => row.deploymentId === r.deploymentId) && first.event === 'deployment-prepared' &&
    first.details.protectedConfigurationRequired === true && digest(initial.recoveryReference) &&
    Number.isSafeInteger(initial.generation) && initial.generation > 0 &&
    tail.event === 'lease-heartbeat' && tail.phase === r.phase && tail.hash === r.heartbeat &&
    Date.parse(tail.details.leaseExpiresAt) === r.leaseExpiresAt);
  const rollback = r.phase === 'ROLLBACK_STARTED';
  check(r.generation >= initial.generation && (rollback || r.generation === initial.generation) &&
    (r.generation === initial.generation) === (r.recoveryReference === initial.recoveryReference));
  const receipts = rows.filter(row => row.event === 'protected-configuration-verified');
  if (r.command === 'unchanged') {
    check(['carrier','compose'].includes(r.kind) && receipts.length <= 1 &&
      ['LEASE_ACQUIRED','MAINTENANCE_REQUESTED','TRAFFIC_BLOCKED','SERVICES_DRAINED',
        'LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED'].includes(r.phase) &&
      !rows.some(row => ['MUTATION_STARTED','ROLLBACK_STARTED','TRAFFIC_OPENED'].includes(row.phase)));
  } else {
    if (r.kind === 'compose') check(r.command === 'verify' && (rollback || r.phase === 'RELEASE_STARTED'));
    else check(r.command === 'record' ? rollback || r.phase === 'SERVICES_DRAINED' :
      r.command === 'verify' && (rollback || ['REMOTE_CHECKPOINT_VERIFIED','GATES_PASSED'].includes(r.phase)));
    check(rows.filter(row => row.event === 'phase-transition').at(-1)?.phase === r.phase &&
      receipts.length === Number(rollback) + Number(r.command === 'verify'));
  }
  check(r.action === (r.command === 'unchanged' || receipts.length ? 'verify' : 'checkpoint'));
  for (const [index, row] of receipts.entries()) {
    const pin = index ? r : initial, d = row.details;
    check(row.phase === (index ? 'ROLLBACK_STARTED' : 'SERVICES_DRAINED') &&
      d.format === 'sabalan-protected-configuration/v1' && d.releaseId === r.releaseId &&
      d.targetCommit === r.targetCommit && d.generation === pin.generation &&
      d.recoveryReference === pin.recoveryReference && digest(d.checkpointReference) &&
      d.checkpointReference === receipts[0].details.checkpointReference &&
      [d.encryptedBackup, d.independentReadback, d.restore, d.independentAdmission].every(digest));
  }
  if (r.kind === 'compose') {
    check(r.checkpointReference === (receipts[0]?.details.checkpointReference ?? null) &&
      r.checkpointReference !== initial.recoveryReference && r.checkpointReference !== r.recoveryReference);
  }
  if (r.kind === 'deployment') {
    const {deploymentId, releaseId, targetCommit, phase, generation, recoveryReference} = r;
    const checkpointReference = r.deployment.checkpointReference;
    check(digest(checkpointReference) && checkpointReference !== initial.recoveryReference &&
      checkpointReference !== recoveryReference && (!receipts.length ||
        checkpointReference === receipts[0].details.checkpointReference) &&
      same(r.deployment, {deploymentId, releaseId, targetCommit, phase, checkpointReference, generation, recoveryReference}));
  }
  return initial;
}

function checkRegistry(r, rows) {
  const end = rows.findIndex(row => row.hash === r.journalAnchor);
  check(end >= 0);
  let current = null, generation = 0, pending;
  const stored = new Map();
  for (const row of rows.slice(0, end + 1)) {
    const d = row.details;
    check(row.phase === 'BIOMETRIC_REGISTRY' && id(d.operationId) && d.operationId !== r.operationId &&
      ['started','stored','protected','prepared','completed','blocked','reconcile','resolved','unpublished'].includes(row.event));
    if (row.event === 'stored') {
      check(d.previous === current && digest(d.reference) && !stored.has(d.reference));
      stored.set(d.reference, d);
    }
    if (row.event === 'prepared') {
      const entry = stored.get(d.reference);
      check(!pending && d.previous === current && entry && (d.action === 'restore' ? d.reference === current :
        entry.operationId === d.operationId && (d.action === 'initialize' ?
          current === null && entry.phase === 'initial' : d.action === 'add' && entry.phase === 'proposed')));
      pending = d;
    }
    if (['completed','resolved','unpublished'].includes(row.event)) {
      if (!pending) {
        check(row.event === 'completed' && ['check','verify','checkpoint'].includes(d.action));
        continue;
      }
      check(d.reference === pending.reference && (row.event === 'completed'
        ? d.operationId === pending.operationId : d.interrupted === pending.operationId));
      if (row.event !== 'unpublished' && current !== pending.reference) {
        current = pending.reference;
        generation++;
      }
      pending = undefined;
    }
  }
  check(!pending && current === r.recoveryReference && generation === r.generation);
  const suffix = rows.slice(end + 1);
  if (r.kind === 'carrier' || r.kind === 'compose') return check(!suffix.length);
  check(same(suffix.map(row => row.event), r.action === 'checkpoint' ?
    ['started','stored','completed'] : ['started','completed']));
  check(suffix.every(row => row.deploymentId === r.deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
    row.details.releaseId === r.releaseId && row.details.operationId === r.operationId &&
    row.details.previous === current && row.details.action === r.action));
  if (r.action === 'checkpoint') {
    const ref = r.deployment.checkpointReference;
    check(!stored.has(ref) && suffix[1].details.phase === 'current' &&
      suffix[1].details.reference === ref && suffix[2].details.reference === ref);
  } else check(suffix.at(-1).details.reference === current);
}

function checkCompose(r, observed) {
  const forward = r.phase === 'RELEASE_STARTED';
  const initial = r.phase === 'LEASE_ACQUIRED';
  const rollback = r.phase === 'ROLLBACK_STARTED';
  check(r.action === 'verify' && ['config','hash','create','rollback'].includes(r.composeAction) &&
    (r.composeAction !== 'hash' || forward || initial) &&
    (r.composeAction !== 'create' || forward) && (r.composeAction !== 'rollback' || !forward));
  // Use the independently pinned selection and both immutable session images.
  const {controlImage, previousImage, selectedImage} = observed;
  check([controlImage, previousImage, selectedImage].every(image =>
    typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image)));
  const restoring = rollback || (!forward && (!initial || r.composeAction === 'rollback' ||
    selectedImage === previousImage));
  check(selectedImage === (restoring ? previousImage : controlImage) && r.image === selectedImage &&
    r.direction === (rollback ? 'rollback' : restoring ? 'unchanged' : 'release') &&
    (restoring || observed.controlCommit === r.targetCommit));
}

function checkSource(r, source) {
  const {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier, leaseExpiresAt} = r;
  check(source.format === 'sabalan-biometric-source-observation/v1' && source.target === 'production' &&
    same(source.cut, {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier, leaseExpiresAt}) &&
    source.heartbeat === r.heartbeat && source.journalAnchor === r.journalAnchor &&
    source.generation === r.generation && source.recoveryReference === r.recoveryReference &&
    source.holder === 'sabalan-lock-' + deploymentId && source.advisoryId === 741936425 &&
    Number.isSafeInteger(source.pid) && source.pid > 0 && /^\d+\.\d{6}$/.test(source.birth));
  const fleet = source.fleet;
  check(Array.isArray(fleet) && fleet.length && fleet.every(item =>
    digest(item.container) && /^sha256:[a-f0-9]{64}$/.test(item.image) &&
    item.source === '/var/lib/sabalanerp/biometric-registry' && item.target === '/run/sabalan-biometric-registry' &&
    item.type === 'bind' && item.readOnly === true && item.propagation === 'rprivate'));
  const ids = fleet.map(item => item.container);
  const images = new Set(fleet.map(item => item.image));
  if (r.kind === 'compose') {
    checkCompose(r, source.compose);
    images.add(r.image);
  }
  check(new Set(ids).size === ids.length && same(ids.sort(), r.containers) &&
    same([...images].sort(), r.images));
}

// The recovery owner independently measures the restored legacy readers.
// Compare the measured topology, not a caller's readiness flag. A recovered
// Worker has its own identity and all restored APIs must reference it.
function checkReaderRecovery(r, details, policy, source, evidence) {
  const {inventory, inventorySha256, rollbackInventory} = details;
  const {executorSha256, workerSha256, readers, carriers} = evidence;
  check(evidence.format === 'sabalan-biometric-reader-recovery/v1' &&
    ['deploymentId','releaseId','targetCommit'].every(key => evidence[key] === r[key] && inventory[key] === r[key]) &&
    inventorySha256 === sha(JSON.stringify(inventory)) && inventorySha256 === policy.inventorySha256 &&
    evidence.inventorySha256 === inventorySha256 && evidence.rollbackInventory === rollbackInventory &&
    evidence.publicationSha256 === inventory.publicationSha256 && evidence.rollbackBuildId === inventory.rollbackBuildId &&
    evidence.previousBackend === inventory.previousBackend && evidence.priorWorker === inventory.priorWorker &&
    evidence.maintenanceSha256 === inventory.maintenanceSha256 &&
    evidence.rollbackReleaseSetSha256 === inventory.rollbackReleaseSetSha256 &&
    [workerSha256, executorSha256, evidence.readbackSha256, evidence.restoreSha256].every(digest) &&
    executorSha256 === policy.readerRecoveryExecutorSha256 &&
    evidence.readbackSha256 === policy.readerReadbackSha256 && evidence.restoreSha256 === policy.readerRestoreSha256 &&
    policy.recoveryReadySha256 === sha(JSON.stringify(evidence)) && source.recoveryReadySha256 === policy.recoveryReadySha256 &&
    Array.isArray(readers) && readers.length && same(readers, inventory.readers) &&
    Array.isArray(carriers) && carriers.length === inventory.carriers.length &&
    new Set(carriers.map(item => item.service)).size === carriers.length &&
    new Set(carriers.map(item => item.activeClaimSha256)).size === carriers.length);
  // Archived decisions without a Worker member remain readable. A new
  // definition must match the independent custody measurement covered by
  // recoveryReadySha256. The host refuses capture without this field.
  if (Object.hasOwn(evidence, 'workerDefinitionSha256') || Object.hasOwn(policy, 'workerDefinitionSha256')) {
    check(digest(evidence.workerDefinitionSha256) &&
      evidence.workerDefinitionSha256 === policy.workerDefinitionSha256);
  }
  const expected = new Set(['backend', ...readers.map(item => item.service)]);
  for (const [i, old] of inventory.carriers.entries()) {
    const item = carriers[i];
    check(expected.delete(old.service) && item.service === old.service && item.image === old.image &&
      item.mountsSha256 === old.mountsSha256 && digest(item.mountsSha256) &&
      item.role === (old.service === 'backend' ? 'standalone' : 'erp-api') &&
      item.status === 'running' && item.health === 'healthy' && item.registry === 'absent' &&
      item.workerSha256 === workerSha256 && digest(item.activeClaimSha256) &&
      (old.service !== 'backend' || item.activeClaimSha256 === workerSha256));
  }
  check(!expected.size);
}

function checkClosedReaders(r, rows, policy, source, restore) {
  const one = event => {
    const matches = rows.filter(row => row.event === event);
    check(matches.length === 1);
    return matches[0];
  };
  const entry = one('biometric-reader-inventory'), closure = one('biometric-readers-drained');
  const phases = rows.filter(row => row.event === 'phase-transition');
  const transitions = phase => phases.filter(row => row.phase === phase);
  const blocked = transitions('TRAFFIC_BLOCKED'), drained = transitions('SERVICES_DRAINED');
  check(blocked.length === 1 && drained.length === 1 && closure.sequence < drained[0].sequence);
  for (const [row, after] of [[entry, blocked[0]], [closure, entry]]) {
    const beat = rows[row.sequence - 2];
    check(row.phase === 'TRAFFIC_BLOCKED' && beat.phase === row.phase && beat.event === 'lease-heartbeat' &&
      beat.sequence > after.sequence && row.previousHash === beat.hash &&
      Date.parse(row.at) >= Date.parse(beat.at) && Date.parse(row.at) < Date.parse(beat.details.leaseExpiresAt));
  }
  const d = closure.details, {inventory, inventorySha256, rollbackInventory, independentReadback} = entry.details;
  check(same(Object.keys(d), ['heartbeat','inventorySha256','rollbackInventory','terminalClaims',
    'descendantClosureSha256','sqlQuietSha256','independentReadback']) &&
    inventory.format === 'sabalan-biometric-reader-inventory/v1' && inventory.heartbeat === entry.previousHash &&
    inventory.maintenanceSha256 === rows[0].details.maintenanceImages.planSha256 &&
    d.heartbeat === closure.previousHash && d.heartbeat !== inventory.heartbeat &&
    d.inventorySha256 === inventorySha256 && d.rollbackInventory === rollbackInventory &&
    rollbackInventory === restore.legacy.rollbackInventory && d.independentReadback !== independentReadback &&
    [independentReadback, d.descendantClosureSha256, d.sqlQuietSha256, d.independentReadback].every(digest) &&
    Array.isArray(d.terminalClaims) && d.terminalClaims.length === inventory.carriers.length &&
    new Set(d.terminalClaims).size === d.terminalClaims.length && d.terminalClaims.every(digest) &&
    sha(JSON.stringify(d)) === r.closureSha256 && r.closureSha256 === policy.closureSha256 &&
    source.closureSha256 === r.closureSha256 && restore.closureSha256 === r.closureSha256);
  checkReaderRecovery(r, entry.details, policy, source, restore.readerRecovery);
}

function installationBoundary(r, rows, policy, source, restore) {
  checkClosedReaders(r, rows, policy, source, restore);
  const first = rows[0], tail = rows.at(-1);
  const phases = rows.filter(row => row.event === 'phase-transition');
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  const cut = cuts[0], d = cut.details;
  const recovering = r.kind === 'pointer-recovery';
  const inspecting = r.kind === 'interruption' || recovering;
  check((inspecting ? r.command === (recovering ? 'reconcile-installation-pointer' : 'inspect-installation') &&
    r.action === (recovering ? 'reconcile' : 'verify') && digest(r.journalAnchor) :
    r.command === 'initialize' && r.action === 'initialize' &&
    r.generation === 0 && r.journalAnchor === null && r.recoveryReference === null) && r.phase === 'MUTATION_STARTED' &&
    first.event === 'deployment-prepared' && !Object.hasOwn(first.details, 'protectedConfigurationRequired') &&
    !Object.hasOwn(first.details, 'protectedConfiguration') && rows.every(row => row.deploymentId === r.deploymentId &&
      !['ROLLBACK_STARTED','TRAFFIC_OPENED','RELEASE_STARTED'].includes(row.phase) &&
      row.event !== 'protected-configuration-verified') &&
    tail.event === 'lease-heartbeat' && tail.phase === r.phase && tail.hash === r.heartbeat &&
    Date.parse(tail.details.leaseExpiresAt) === r.leaseExpiresAt &&
    same(phases.slice(-5).map(row => row.phase), ['TRAFFIC_BLOCKED','SERVICES_DRAINED',
      'LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED']) &&
    cuts.length === 1 && cut.hash === r.installation && cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    cut.sequence > phases.at(-2).sequence && cut.sequence < phases.at(-1).sequence &&
    d.format === 'sabalan-biometric-installation/v1' && d.releaseId === r.releaseId && d.targetCommit === r.targetCommit &&
    [d.legacyCheckpoint, d.rollbackInventory, d.independentReadback].every(digest));
  const legacy = {legacyCheckpoint: d.legacyCheckpoint, rollbackInventory: d.rollbackInventory,
    independentReadback: d.independentReadback};
  check(same(policy.installation, {cut: cut.hash, ...legacy, heartbeat: tail.hash}) &&
    same(source.installation, {cut: cut.hash, maintenance: 'closed',
      registry: inspecting && r.interruption.status !== 'sealed-absent' ? 'published-empty' : 'empty',
      priorEnrollment: 'absent', rollbackInventory: d.rollbackInventory}) &&
    same(restore.legacy, legacy) && digest(restore.initialMemberSha256) &&
    restore.initialMemberSha256 === source.initialMemberSha256);
}

function initialJournal(r, entries, restore) {
  const p = r.preparation;
  check(same(entries.map(row => row.event), ['started','stored','prepared']) &&
    entries.every((row, i) => row.deploymentId === r.deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
      row.details.action === 'initialize' && row.details.previous === null && row.details.releaseId === r.releaseId &&
      row.details.operationId === r.operationId && id(row.details.actor) && row.details.actor === entries[0].details.actor &&
      (!i || row.details.reference === p.reference)) && entries[1].details.phase === 'initial' &&
    digest(p.reference) && p.reference !== restore.legacy.legacyCheckpoint &&
    same(p, {generation: 1, previous: null, operationId: r.operationId, reference: p.reference,
      journalAnchor: entries[2].hash}) && restore.members[p.reference].registryMemberSha256 === restore.initialMemberSha256);
}

function pointerEvidenceBoundary(r, rows, uid, policy) {
  const {status, preparation, evidence, history} = r.interruption;
  const {operationId, reference} = preparation;
  const {writer, linkedTemporary, localSha256, remoteSha256, uploadSha256} = evidence;
  const recovered = writer !== operationId;
  const names = fs.readdirSync(incoming).filter(name => name.endsWith('-pointer-recovery.json'));
  check(digest(writer) && writer !== r.operationId && typeof linkedTemporary === 'boolean' &&
    same(names, recovered ? [writer + '-pointer-recovery.json'] : []) &&
    (!linkedTemporary || (recovered && localSha256 === null && uploadSha256 === null)) &&
    same(Object.keys(evidence).sort(), ['linkedTemporary','localSha256','remoteSha256','requestSha256','uploadSha256','writer']));
  const prefix = incoming + '/' + writer;
  const file = prefix + '-evidence.json';
  const kind = recovered ? 'pointer-recovery' : 'installation';
  const bytes = read(prefix + '-' + kind + '.json', uid, 0o600, 65536);
  const request = json(bytes);
  check(sha(bytes) === evidence.requestSha256 && request.operationId === writer &&
    request.kind === kind && request.installation === r.installation && request.closureSha256 === r.closureSha256);
  if (recovered) {
    const p = request.pointerRecovery;
    const beat = rows.find(row => row.hash === request.heartbeat);
    check(beat?.event === 'lease-heartbeat' && beat.phase === r.phase && beat.sequence < rows.at(-1).sequence &&
      Date.parse(beat.details.leaseExpiresAt) === request.leaseExpiresAt &&
      request.command === 'reconcile-installation-pointer' && request.action === 'reconcile' &&
      request.deploymentId === r.deploymentId && request.releaseId === r.releaseId && request.targetCommit === r.targetCommit &&
      same(request.interruption, {status: 'pointer-pending', preparation, history}) &&
      p.operationId === operationId && p.generation === 1 && p.recoveryReference === reference &&
      p.journalAnchor === r.journalAnchor && p.preparedAnchor === preparation.journalAnchor &&
      p.heartbeat === beat.hash && p.installation === r.installation);
    const envelope = JSON.parse(read(prefix + '-pointer-recovery.signed', uid, 0o600, 65536).toString('utf8'));
    const decision = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
    check(decision.kind === kind && decision.approved === true && decision.requestSha256 === sha(bytes) &&
      decision.proof.operationId === writer && same(decision.proof.pointerRecovery, p) &&
      decision.proof.closureSha256 === r.closureSha256 && decision.proof.recoveryReadySha256 === policy.recoveryReadySha256);
    for (const suffix of ['-evidence.json','-evidence.json.uploading'])
      check(!fs.lstatSync(incoming + '/' + operationId + suffix, {throwIfNoEntry: false}));
  } else check(evidence.requestSha256 === history.installation.requestSha256);
  const body = {installation: r.installation, ...(recovered ? {operationId} : {}), generation: 1,
    recoveryReference: reference, journalAnchor: r.journalAnchor, ...(recovered ? {result: 'pointer-recovered'} : {})};
  const expected = Buffer.from(JSON.stringify({...request, kind: 'evidence', evidence: body}) + '\n');
  if (status === 'committed') {
    check(!linkedTemporary && remoteSha256 === sha(expected) && localSha256 === remoteSha256 &&
      read(file, uid, 0o600, 65536).equals(expected) && uploadSha256 === null);
  } else {
    check(status === 'pointer-evidence-pending' && remoteSha256 === null &&
      (localSha256 === null || digest(localSha256)) && !fs.lstatSync(file, {throwIfNoEntry: false}) &&
      !rows.some(row => row.event === 'biometric-installation-completed'));
  }
  if (uploadSha256 === null) check(!fs.lstatSync(file + '.uploading', {throwIfNoEntry: false}));
  else {
    const partial = read(file + '.uploading', uid, 0o600, 65536, true);
    check(localSha256 === sha(expected) && uploadSha256 === sha(partial) && expected.subarray(0, partial.length).equals(partial));
  }
}

function interruptionBoundary(r, entries, rows, restore, policy, source, uid) {
  const {status, preparation, history} = r.interruption;
  const {operationId, reference} = preparation;
  const present = status === 'committed' || status === 'pointer-evidence-pending';
  const completed = present || status === 'pointer-pending';
  check(digest(operationId) && operationId !== r.operationId &&
    (completed || status === 'sealed-absent' || status === 'published-pending') &&
    same(r.interruption, {status, preparation, history, ...(present ? {evidence: r.interruption.evidence} : {})}) &&
    same(source.interruption, r.interruption) &&
    same(policy.interruption, r.interruption) && entries.at(-1).hash === r.journalAnchor &&
    r.generation === Number(present) && r.recoveryReference === (present ? reference : null));
  if (present) pointerEvidenceBoundary(r, rows, uid, policy);
  initialJournal({...r, operationId, preparation}, entries.slice(0, 3), restore);
  const last = entries[3];
  check(entries.length === 3 ? !completed : entries.length === 4 &&
    last.event === (completed ? 'completed' : 'reconcile') && last.deploymentId === r.deploymentId &&
    last.phase === 'BIOMETRIC_REGISTRY' && last.details.actor === entries[0].details.actor &&
    last.details.operationId === operationId && last.details.action === 'initialize' &&
    last.details.previous === null && last.details.reference === reference && last.details.releaseId === r.releaseId);
  const {interruption, pointerRecovery, ...common} = r;
  if (r.kind === 'pointer-recovery') {
    const cut = rows.find(row => row.hash === r.installation);
    const before = rows[cut.sequence - 2];
    const maintenance = rows[0].details.maintenanceImages;
    check(status === 'pointer-pending' && before.event === 'lease-heartbeat' && before.phase === cut.phase &&
      Date.parse(cut.at) >= Date.parse(before.at) && Date.parse(cut.at) < Date.parse(before.details.leaseExpiresAt) &&
      !rows.some(row => row.event.startsWith('biometric-installation-') && row !== cut) &&
      policy.command === r.command && policy.action === r.action &&
      policy.validFrom >= Date.parse(rows.at(-1).at) && policy.validUntil > Date.now() + 30000 &&
      [policy.approvalSha256, policy.maintenanceSha256, source.executorSha256].every(digest) &&
      maintenance.planSha256 === policy.maintenanceSha256 && source.maintenanceSha256 === maintenance.planSha256 &&
      maintenance.content.applicationCommit === r.targetCommit &&
      same(maintenance.content.target, {composeFile: 'docker-compose.prod.yml', qaPlanSha256: null}) &&
      /^sha256:[a-f0-9]{64}$/.test(source.controlImage) && maintenance.content.images.backend.image === source.controlImage &&
      (!Object.hasOwn(rows[0].details, 'rollbackRuntimeBackendImage') ||
        rows[0].details.rollbackRuntimeBackendImage === source.rollbackReleaseSet.backend) &&
      same(pointerRecovery, policy.pointerRecovery) && same(pointerRecovery, source.pointerRecovery) &&
      same(pointerRecovery, {approvalSha256: policy.approvalSha256, maintenanceSha256: maintenance.planSha256,
        rollbackReleaseSetSha256: policy.rollbackReleaseSetSha256, executorSha256: source.executorSha256,
        installation: cut.hash, heartbeat: r.heartbeat, operationId, preparedAnchor: preparation.journalAnchor,
        journalAnchor: last.hash, generation: 1, recoveryReference: reference}) &&
      policy.manifest.interruptionRecovery === source.executorSha256 && restore.recoveryHandoff === policy.recoveryHandoff);
    gateHandoff(pointerRecovery, policy, source);
    for (const suffix of ['-evidence.json','-evidence.json.uploading']) {
      check(!fs.lstatSync(incoming + '/' + operationId + suffix, {throwIfNoEntry: false}));
    }
  }
  let original;
  for (const kind of ['installation','initial']) {
    const prefix = incoming + '/' + operationId + '-' + kind;
    const bytes = read(prefix + '.json', uid, 0o600, 65536);
    const prior = json(bytes);
    const beat = rows.find(row => row.hash === prior.heartbeat);
    original ??= {heartbeat: prior.heartbeat, leaseExpiresAt: prior.leaseExpiresAt};
    check(beat?.event === 'lease-heartbeat' && beat.phase === r.phase &&
      beat.sequence > rows.find(row => row.hash === r.installation).sequence && beat.sequence < rows.at(-1).sequence &&
      Date.parse(beat.details.leaseExpiresAt) === prior.leaseExpiresAt &&
      same(prior, {...common, kind, operationId, command: 'initialize', action: 'initialize', generation: 0,
        recoveryReference: null, journalAnchor: null, ...original, ...(kind === 'initial' ? {preparation} : {})}));
    // Independent custody pins the two archived decisions. They grant no live admission.
    const envelope = JSON.parse(read(prefix + '.signed', uid, 0o600, 65536).toString('utf8'));
    const decision = r.kind === 'interruption' && rows.some(row => row.event === 'biometric-installation-completed')
      ? admissionHistoryVerifier().verify(envelope)
      : JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
    check(decision.kind === kind && decision.approved === true && decision.requestSha256 === sha(bytes) &&
      decision.proof.operationId === operationId && decision.proof.installation === r.installation &&
      decision.proof.closureSha256 === r.closureSha256 && decision.proof.recoveryReadySha256 === policy.recoveryReadySha256 &&
      decision.proof.initialMemberSha256 === restore.initialMemberSha256 &&
      same(history[kind], {requestSha256: sha(bytes), decisionSha256: sha(JSON.stringify(decision))}));
  }
}

// The administrator supplies the descriptor through independent custody.
// Compare its fixed serialization with both the policy and the measured host.
// This does not certify executable availability or authorize a handoff.
function gateHandoff(r, policy, source) {
  const manifest = {format: 'sabalan-biometric-recovery-handoff/v1', maintenanceSha256: r.maintenanceSha256};
  for (const role of ['custody','earlyRecovery','interruptionRecovery','carrierStaging',
    'generationOneHandoff','enrolledRollback','publicationGates']) {
    check(digest(policy.manifest?.[role]));
    manifest[role] = policy.manifest[role];
  }
  check(same(policy.manifest, manifest) && sha(JSON.stringify(manifest)) === policy.recoveryHandoff &&
    source.recoveryHandoff === policy.recoveryHandoff &&
    policy.rollbackReleaseSetSha256 === r.rollbackReleaseSetSha256);
  if (r.command === 'installation-preflight') {
    check(r.rollbackReleaseSetSha256 === null && source.rollbackReleaseSet === null);
    return;
  }
  checkRollbackImages(r, source);
}

function checkRollbackImages(r, source) {
  const images = source.rollbackReleaseSet;
  const roles = ['backend','frontend','nginx','postgres'];
  if (Object.hasOwn(images, 'clamav')) roles.push('clamav');
  roles.sort();
  check(same(Object.keys(images).sort(), roles) &&
    roles.every(role => typeof images[role] === 'string' && /^sha256:[a-f0-9]{64}$/.test(images[role])) &&
    sha(JSON.stringify(roles.map(role => [role, images[role]]))) === r.rollbackReleaseSetSha256 &&
    source.previousApplicationTopology === 'erp-only' && source.targetApplicationTopology === 'erp-only');
}

function stagedReaders(r, policy, source) {
  const services = new Set();
  const identities = source.fleet.map(item => {
    const {container, service, image, buildId, state, restartPolicy} = item;
    check(!services.has(service) && item.project === 'sabalanerp' && item.oneoff === false &&
      state.status === 'created' && state.pid === 0 && state.running === false && state.paused === false &&
      state.restarting === false && state.dead === false && state.oomKilled === false &&
      state.exitCode === 0 && state.error === '' && state.startedAt === '0001-01-01T00:00:00Z' &&
      state.finishedAt === state.startedAt && item.restartCount === 0 && restartPolicy.name === 'no' &&
      restartPolicy.maximumRetryCount === 0 && item.autoRemove === false && item.publishAllPorts === false &&
      ['none','sabalanerp_app_network'].includes(item.networkMode) &&
      [item.portBindings, item.ports].every(ports => ports === null || same(ports, {})));
    services.add(service);
    if (service === 'backend') check(image === source.rollbackReleaseSet.backend && buildId === null && item.role === 'standalone');
    else check(id(buildId) && item.role === 'erp-api' && service === 'backend-api-' + sha(buildId).slice(0,48));
    return [container, service, image, buildId];
  });
  check(services.has('backend') && source.fleet.some(item => item.image === source.rollbackReleaseSet.backend) &&
    digest(r.stagedFleetSha256) && policy.stagedFleetSha256 === r.stagedFleetSha256 &&
    sha(JSON.stringify(identities.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))) === r.stagedFleetSha256);
}

// The request omits both host paths. Rebuild the exact host digest from
// independent custody, never from a transfer-owned file or a caller path.
const recovering = r => r.command === 'installation-drain-recover';
const interruptedDrain = r => recovering(r) || r.command === 'installation-drain-recovery-check';
const beforeDrain = r => interruptedDrain(r) || ['installation-inventory','installation-drain-check',
  'installation-drain','installation-drained'].includes(r.command);
function gateRequest(r, policy, source) {
  const preflight = r.command === 'installation-preflight';
  const capturing = beforeDrain(r);
  const preparing = r.command === 'installation-prepare';
  const initializing = r.command === 'installation-initialize';
  const completing = r.kind === 'installation-completion';
  const staged = r.kind === 'installation-staged';
  const fields = ['format','kind','operationId','command','phase','approvalSha256','maintenanceSha256',
    'installationRequestSha256','rollbackReleaseSetSha256','reviewExpiresAt'];
  const identity = ['deploymentId','releaseId','targetCommit','heartbeat','installation'];
  if (r.kind === 'reader-recovery-step') {
    check(recovering(r) && ['intent','before','after'].includes(r.stage) && Number.isSafeInteger(r.index) &&
      (r.stage === 'intent' ? r.index === -1 && r.exited === null : r.index >= 0) &&
      [r.gateOperationId,r.inventorySha256,r.rollbackInventory,r.drainIntentSha256,r.recoveryReadySha256,
        r.recoveryHandoff,r.recoveryIntentSha256,r.previousReadback].every(digest));
    fields.push('gateOperationId','inventorySha256','rollbackInventory','drainIntentSha256','recoveryReadySha256',
      'recoveryHandoff','recoveryIntentSha256','stage','index','previousReadback','exited');
    if (Object.hasOwn(r, 'rebindWorkerSha256')) fields.push('rebindWorkerSha256');
  }
  if (!preflight) fields.push(...identity, 'databaseOid', 'systemIdentifier');
  if (!preflight && !capturing) fields.push('closureSha256');
  if (r.command === 'installation-stage') {
    check(digest(r.workerReference));
    fields.push('workerReference');
  }
  if (completing) fields.push('completed');
  if (staged) {
    check(r.command === 'installation-stage');
    fields.push('stagedFleetSha256');
  }
  check(same(Object.keys(r).sort(), fields.sort()) && (preflight || capturing || preparing || initializing ||
    r.command === 'installation-stage') && (!completing || initializing) &&
    r.phase === (preflight ? 'PREFLIGHT' : capturing ? 'TRAFFIC_BLOCKED' : preparing ? 'REMOTE_CHECKPOINT_VERIFIED' : 'MUTATION_STARTED') &&
    [r.approvalSha256, r.maintenanceSha256, policy.recoveryHandoff].every(digest) &&
    policy.command === r.command && policy.approvalSha256 === r.approvalSha256 &&
    policy.maintenanceSha256 === r.maintenanceSha256 && source.maintenanceSha256 === policy.maintenanceSha256 &&
    source.target === 'production' &&
    source.format === 'sabalan-biometric-source-observation/v1' && source.repository === '/opt/sabalanerp' &&
    typeof source.sessionPath === 'string' && source.sessionPath.startsWith('/') &&
    source.sessionPath.endsWith('/active-deployment-session.json') && source.sessionPath === policy.sessionPath &&
    !source.sessionPath.slice(1).split('/').some(s => !s || s === '.' || s === '..'));
  gateHandoff(r, policy, source);
  const keys = ['repository','sessionPath','phase','command','approvalSha256','maintenanceSha256'];
  if (!preflight) keys.push(...identity);
  const input = {...r, repository: source.repository, sessionPath: source.sessionPath};
  check(sha(JSON.stringify(keys.sort().map(key => [key, input[key]]))) === r.installationRequestSha256);
  check(source.registry === (completing ? 'published-empty' : initializing || staged ? 'empty' : 'absent') &&
    source.generation === Number(completing) && source.priorEnrollment === 'absent');
  if (!completing) check(source.recoveryReference === null && source.journalAnchor === null &&
    policy.registryJournalSha256 === null);
  if (preflight) {
    check(source.cut === null && source.heartbeat === null && policy.deploymentJournalSha256 === null &&
      r.reviewExpiresAt <= Date.now() + 60000);
    return;
  }
  check(id(r.deploymentId) && id(r.releaseId) && typeof r.targetCommit === 'string' && /^[a-f0-9]{40}$/.test(r.targetCommit) &&
    digest(r.heartbeat) && (capturing || preparing ? r.installation === null : digest(r.installation)) &&
    typeof r.databaseOid === 'string' && typeof r.systemIdentifier === 'string' &&
    /^[1-9][0-9]{0,9}$/.test(r.databaseOid) && /^[1-9][0-9]{0,19}$/.test(r.systemIdentifier) &&
    source.maintenance === 'closed' && source.heartbeat === r.heartbeat &&
    source.holder === 'sabalan-lock-' + r.deploymentId && source.advisoryId === 741936425 &&
    Number.isSafeInteger(source.pid) && source.pid > 0 && /^\d+\.\d{6}$/.test(source.birth));
  const {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier} = r;
  check(same(source.cut, {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier,
    leaseExpiresAt: r.reviewExpiresAt}));
  if (initializing || staged) {
    const containers = source.fleet.map(item => item.container).sort();
    const images = [...new Set(source.fleet.map(item => item.image))].sort();
    checkSource({...r, containers, images, leaseExpiresAt: r.reviewExpiresAt,
      generation: Number(completing), recoveryReference: completing ? r.completed.recoveryReference : null,
      journalAnchor: completing ? r.completed.journalAnchor : null}, source);
    if (staged) stagedReaders(r, policy, source);
  }
}

function drainIntent(r, inventory, policy) {
  const {deploymentId, releaseId, targetCommit, heartbeat} = r;
  const {inventorySha256, rollbackInventory, recoveryHandoff, recoveryReadySha256, executorSha256, independentReadback} = policy;
  const order = inventory.carriers.filter(item => item.service !== 'backend').map(item => item.id);
  order.push(inventory.carriers.find(item => item.service === 'backend').id);
  return Buffer.from(JSON.stringify({format: 'sabalan-biometric-reader-drain/v1', deploymentId, releaseId,
    targetCommit, heartbeat, inventorySha256, rollbackInventory, recoveryHandoff, recoveryReadySha256, executorSha256,
    admission: independentReadback, order}) + '\n');
}

// Independently pin the original execution decision in root custody. The
// host also authenticates its signature. An old decision grants no authority.
function priorDrain(r, rows, policy, source, root, uid, capture, verifier) {
  const op = policy.drainOperationId;
  check(digest(op) && op !== r.operationId && digest(policy.drainDecisionSha256) &&
    source.drainIntentSha256 === policy.drainIntentSha256);
  const intent = capture(root + '/installation-gate.intent.json', 0, 0o400, 65536);
  check(sha(intent) === policy.drainIntentSha256);
  const prefix = storage + '/' + op + '-installation-gate';
  const decision = verifier.verify(JSON.parse(capture(prefix + '.signed', uid, 0o600, 65536)));
  const raw = capture(prefix + '.json', uid, 0o600, 65536);
  const original = json(raw);
  const beat = rows.find(row => row.hash === original.heartbeat);
  check(original.command === 'installation-drain' && original.format === r.format &&
    original.kind === 'installation-gate' && original.operationId === op && beat?.event === 'lease-heartbeat' &&
    beat.sequence < rows.at(-1).sequence && original.heartbeat !== r.heartbeat &&
    ['phase','deploymentId','releaseId','targetCommit','approvalSha256','maintenanceSha256',
      'rollbackReleaseSetSha256','databaseOid','systemIdentifier'].every(key => original[key] === r[key]));
  const base = custody + '/' + op;
  directory(base, 0);
  const file = base + '/installation-gate.';
  const prior = json(capture(file + 'policy.json', 0, 0o400, 16384));
  check(prior.format === policy.format && prior.target === 'production' && prior.kind === original.kind &&
    prior.operationId === op && prior.requestSha256 === sha(raw) && same(prior.manifest, policy.manifest) &&
    prior.validUntil <= original.reviewExpiresAt && prior.validUntil > prior.readBackAt + 30000 &&
    prior.readBackAt <= Date.parse(rows.at(-1).at) && prior.independentReadback !== policy.independentReadback &&
    ['inventorySha256','rollbackInventory','recoveryHandoff','executorSha256','recoveryReadySha256',
      'drainIntentSha256','sessionPath'].every(key => prior[key] === policy[key]));
  const pinned = (name, key, limit = 65536) => {
    const bytes = capture(file + name, 0, 0o400, limit);
    check(sha(bytes) === prior[key]);
    return bytes;
  };
  const before = json(pinned('source.json','sourceSha256'));
  if (recovering(r)) check(same(before.readerRecovery, source.readerRecovery));
  const past = journal(pinned('deployment.jsonl','deploymentJournalSha256',16 * 1024 ** 2));
  check(same(past, rows.slice(0, beat.sequence)) && before.pid === source.pid && before.birth === source.birth);
  gateRequest(original, prior, before);
  gateCut(original, past, prior, before, null);
  readerObservations(original, past, prior, before, json(pinned('readback.json','independentReadback')));
  const inventory = past.find(row => row.event === 'biometric-reader-inventory').details.inventory;
  check(intent.equals(drainIntent(original, inventory, prior)));
  const {format, kind, operationId, ...binding} = original;
  const p = decision.proof;
  if (interruptedDrain(r)) {
    check(source.intentWrittenAt >= p.readBackAt && source.intentWrittenAt < p.expiresAt - 30000 &&
      source.intentWrittenAt >= Date.parse(beat.at) && source.intentWrittenAt <= Date.parse(rows.at(-1).at));
  }
  check(sha(JSON.stringify(decision)) === policy.drainDecisionSha256 && decision.approved === true &&
    decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind &&
    decision.requestSha256 === sha(raw) && p.format === 'sabalan-biometric-installation-gate/v1' &&
    p.operationId === operationId && p.target === 'production' && same(p.binding, binding) &&
    p.independentAdmission === r.approvalSha256 && same(p.manifest, policy.manifest) &&
    Number.isSafeInteger(p.validFrom) && Number.isSafeInteger(p.expiresAt) &&
    p.validFrom >= prior.validFrom && p.validFrom <= p.observedAt &&
    p.expiresAt > p.readBackAt + 30000 && p.expiresAt <= prior.validUntil &&
    ['inventorySha256','rollbackInventory','recoveryHandoff','executorSha256','recoveryReadySha256',
      'drainIntentSha256','independentReadback','sourceSha256','heartbeat','observedAt','readBackAt',
      'unknownCount','rollbackReleaseSetSha256'].every(key => p[key] === prior[key]));
  return prior.independentReadback;
}

// Reconstruct the controller's inventory from two independent-custody captures.
// Neither the request nor the transfer directory supplies a reader list.
function readerObservations(r, rows, policy, source, second, step) {
  const {observedAt, ...first} = source;
  const {observedAt: readBackAt, ...again} = second;
  const beat = rows.at(-1);
  check(r.kind === (step ? 'reader-recovery-step' : 'installation-gate') &&
    same(first, again) && JSON.stringify(first.fleet) === JSON.stringify(again.fleet) &&
    policy.validFrom >= Date.parse(beat.at) &&
    observedAt === policy.observedAt && readBackAt === policy.readBackAt &&
    [observedAt, readBackAt].every(Number.isSafeInteger) && observedAt >= Date.parse(beat.at) &&
    policy.validFrom <= observedAt && observedAt < readBackAt && readBackAt <= Date.now() &&
    readBackAt < policy.validUntil && source.operationId === r.operationId &&
    policy.sourceSha256 !== policy.independentReadback && digest(policy.independentReadback) &&
    digest(policy.rollbackInventory) && source.rollbackInventory === policy.rollbackInventory);
  const {deploymentId, releaseId, targetCommit, maintenanceSha256, rollbackReleaseSetSha256} = r;
  const complete = r.command === 'installation-drained';
  const interrupted = interruptedDrain(r);
  const prior = rows.find(row => row.event === 'biometric-reader-inventory')?.details;
  const heartbeat = prior ? prior.inventory.heartbeat : r.heartbeat;
  const terminals = new Map();
  const {publicationSha256, rollbackBuildId, priorWorker, fleet} = source;
  const previousBackend = source.rollbackReleaseSet.backend, candidateBackend = source.controlImage;
  check([publicationSha256, priorWorker].every(digest) && Array.isArray(source.readers) && source.readers.length &&
    Array.isArray(fleet) && new Set(fleet.map(item => item.container)).size === fleet.length);
  const services = new Map([['backend', previousBackend]]);
  const builds = new Set();
  const readers = source.readers.map(({service, buildId, image}) => {
    check(id(buildId) && !builds.has(buildId) && /^sha256:[a-f0-9]{64}$/.test(image));
    builds.add(buildId);
    if (service === 'backend') check(image === previousBackend);
    else check(service === 'backend-api-' + sha(buildId).slice(0,48) && !services.has(service));
    services.set(service, image);
    return {service, buildId, image};
  });
  check(builds.has(source.currentBuildId) && builds.has(source.legacyBuildId) &&
    (rollbackBuildId === null || builds.has(rollbackBuildId)) && fleet.length === services.size);
  const carriers = [...services.keys()].sort().map(service => {
    const item = fleet.find(row => row.service === service);
    // Exited APIs retain their original claim until independently rebound.
    const linkedWorker = step && item?.status === 'exited' ? prior.inventory.priorWorker : priorWorker;
    check(item && digest(item.container) && item.image === services.get(service) &&
      item.project === 'sabalanerp' && item.oneoff === false && item.registry === 'absent' &&
      item.role === (service === 'backend' ? 'standalone' : 'erp-api') && item.workerSha256 === linkedWorker &&
      item.paused === false && item.restarting === false && item.privileged === false && item.oomKilled === false &&
      Number.isFinite(Date.parse(item.startedAt)) &&
      Number.isSafeInteger(item.restartCount) && item.restartCount >= 0 &&
      Array.isArray(item.mountHashes) && item.mountHashes.length && item.mountHashes.every(digest));
    const closed = complete || (interrupted && item.status === 'exited');
    if (interrupted) check(item.dead === false && item.error === '' && item.autoRemove === false &&
      ['', 'SIGTERM', 'TERM', '15'].includes(item.stopSignal ?? '') && ['no','unless-stopped'].includes(item.restartPolicy.name));
    const claim = item.claim;
    const bytes = nativeReaderBytes(claim);
    check(item.claimSha256 === sha(bytes) &&
      claim.format === 'sabalan-runtime-native/v1' && claim.role === item.role &&
      claim.phase === (closed ? 'QUIESCENT' : 'ACTIVE') && claim.clusterIdentifier === r.systemIdentifier &&
      claim.initialDatabase.name === 'sabalanerp' && claim.initialDatabase.oid === r.databaseOid &&
      /^[a-f0-9]{48}$/.test(claim.instanceId) && claim.namespace === 'sabalan-rt-' + claim.instanceId &&
      (service === 'backend' || (claim.workerSha256 === linkedWorker &&
        claim.buildId === readers.find(reader => reader.service === service).buildId)));
    const active = {...claim, phase: 'ACTIVE'};
    if (closed) {
      check(item.status === 'exited' && item.pid === 0 && item.running === false && item.exitCode === 0 &&
        item.error === '' && Date.parse(item.finishedAt) >= Date.parse(item.startedAt) &&
        claim.nativeReaped === true && claim.databaseQuiet === true && claim.nativeStatus === 0 &&
        typeof claim.stoppedBySignal === 'boolean');
      for (const key of ['nativeReaped','databaseQuiet','nativeStatus','stoppedBySignal','activeClaimSha256']) delete active[key];
      terminals.set(service, sha(JSON.stringify(JSON.parse(bytes))));
    } else {
      // Only the original reader's loopback probe closes with the marker.
      // Both independently captured samples above must agree, including the claim.
      const blocked = item.health === 'maintenance-closed' && beat.phase === 'TRAFFIC_BLOCKED' &&
        ['installation-inventory','installation-drain-check','installation-drain'].includes(r.command) &&
        service === 'backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54' &&
        item.container === '54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c' &&
        item.image === 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13' &&
        item.startedAt === '2026-12-31T05:36:47.097753166Z' && item.restartCount === 0 &&
        item.claimSha256 === 'c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80' &&
        linkedWorker === '02f6ee323039ae92ba04d24ce4566d616518e524e9471edcc81dc98b8573a707' &&
        claim.previousSha256 === '991d0617eaa71f330fba3a37fb41c4b3bebeae35906372f6e18b9d98d6b4f664' &&
        claim.commit === '0607764cfee13baed3ee7638acd966e5e711daaf' && item.error === '';
      const returned = step && beat.phase === 'TRAFFIC_BLOCKED' && item.health === 'maintenance-closed';
      if (returned) verifyClosedApiReturn(r, prior, step.gateFleet.find(t=>t.container===item.container), item, linkedWorker);
      else check(!Object.hasOwn(item,'maintenanceClosure'));
      check(item.status === 'running' && (item.health === 'healthy' || blocked || returned) && item.running === true &&
        Number.isSafeInteger(item.pid) && item.pid > 1);
    }
    const activeClaimSha256 = sha(nativeReaderBytes(active));
    const lifetimeSha256 = sha(JSON.stringify([item.startedAt, item.restartCount]));
    check((!closed || claim.activeClaimSha256 === activeClaimSha256) &&
      (service !== 'backend' || activeClaimSha256 === priorWorker));
    const original = closed ? prior.inventory.carriers.find(c => c.service === service) : null;
    return {service, id: item.container, image: item.image, status: closed ? original.status : item.status,
      health: closed ? original.health : item.health, activeClaimSha256,
      instanceSha256: closed ? original.instanceSha256 : sha(JSON.stringify([item.pid, item.startedAt, item.restartCount])),
      lifetimeSha256,
      mountsSha256: sha(JSON.stringify([...item.mountHashes].sort()))};
  });
  const inventory = {format: 'sabalan-biometric-reader-inventory/v1', deploymentId, releaseId, targetCommit,
    maintenanceSha256, heartbeat, rollbackReleaseSetSha256, publicationSha256, rollbackBuildId, priorWorker,
    previousBackend, candidateBackend, readers, carriers};
  if (step) {
    checkReaderRecovery(r, prior, policy, source, source.readerRecovery);
    return verifyRecoveryCensus(r, policy, source, second, inventory, terminals, step);
  }
  check(sha(JSON.stringify(inventory)) === policy.inventorySha256);
  if (!prior) return;
  if (!complete && !interrupted) check(source.drainIntentSha256 === null);
  checkReaderRecovery(r, prior, policy, source, source.readerRecovery);
  check(same(prior.inventory, inventory) && policy.independentReadback !== prior.independentReadback &&
    digest(policy.executorSha256) && source.executorSha256 === policy.executorSha256 &&
    digest(policy.recoveryReadySha256) && source.recoveryReadySha256 === policy.recoveryReadySha256 &&
    policy.heartbeat === r.heartbeat && prior.rollbackInventory === policy.rollbackInventory);
  if (!complete && !interrupted) {
    const plan = source.drainPlan;
    check(plan.format === 'sabalan-legacy-backend-signal/v2' && plan.deploymentId === deploymentId &&
      plan.releaseId === releaseId && plan.signalDelivered === false && plan.productionMutation === false &&
      plan.snapshot.container.kind === 'NATIVE_WRAPPER_NOT_REQUIRED' &&
      plan.snapshot.container.containerId === carriers[0].id && plan.snapshot.container.image === previousBackend &&
      same(source.unknownReaders, []) && policy.unknownCount === 0);
    if (r.command === 'installation-drain') {
      check(fleet.every(item => ['', 'SIGTERM', 'TERM', '15'].includes(item.stopSignal ?? '') &&
        item.autoRemove === false && ['no','unless-stopped'].includes(item.restartPolicy.name)) &&
        sha(drainIntent(r, inventory, policy)) === policy.drainIntentSha256);
    } else check(r.command === 'installation-drain-check' && !Object.hasOwn(policy, 'drainIntentSha256'));
    return;
  }
  let servicesInOrder;
  if (interrupted) {
    // The intent stops API containers in inventory order, then the Worker.
    // Even a full prefix is only an observation under this command.
    const order = [...carriers.filter(item => item.service !== 'backend'), carriers.find(item => item.service === 'backend')];
    const prefix = order.slice(0, terminals.size);
    // A restarted Worker would invalidate every dependent API claim.
    // Observation may still report this cut, including on a full drain.
    if (recovering(r)) {
      check(carriers.length === 2 && policy.rebindWriterSha256 === policy.manifest.earlyRecovery &&
        policy.recoveryExecutorSha256 === policy.manifest.earlyRecovery &&
        source.rebindWriterSha256 === policy.rebindWriterSha256 &&
        source.recoveryExecutorSha256 === policy.recoveryExecutorSha256);
    }
    servicesInOrder = prefix.map(item => item.service);
    const finished = prefix.map(item => Date.parse(fleet.find(row => row.container === item.id).finishedAt));
    check(terminals.size > 0 && servicesInOrder.every(service => terminals.has(service)) &&
      same(policy.stopped, prefix.map(item => item.id)) && same(policy.finished, finished) &&
      Number.isSafeInteger(source.intentWrittenAt) &&
      finished.every((at, i) => at > (i ? finished[i - 1] : source.intentWrittenAt) && at <= Date.parse(beat.at)) &&
      new Set(fleet.map(item => item.claim.namespace)).size === fleet.length &&
      same(source.unknownReaders, []) && policy.unknownCount === 0 && !Object.hasOwn(policy, 'closureSha256'));
  } else {
    servicesInOrder = ['backend', ...readers.filter(row => row.service !== 'backend').map(row => row.service)];
    check(terminals.size === carriers.length);
  }
  const terminalClaims = servicesInOrder.map(service => terminals.get(service));
  const {descendants, sqlQuiet} = source;
  check(new Set(terminalClaims).size === terminals.size && same(terminalClaims, policy.terminalClaims) &&
    same(descendants, servicesInOrder.map(service => ({service, container: fleet.find(row => row.service === service).container,
      namespace: fleet.find(row => row.service === service).claim.namespace, processes: []}))) &&
    same(sqlQuiet, {databaseOid: r.databaseOid, systemIdentifier: r.systemIdentifier,
      namespaces: descendants.map(row => row.namespace), sessions: [], preparedTransactions: []}) &&
    sha(JSON.stringify(descendants)) === policy.descendantClosureSha256 &&
    sha(JSON.stringify(sqlQuiet)) === policy.sqlQuietSha256 &&
    policy.remainingDescendants === 0 && policy.remainingSessions === 0 && policy.preparedTransactions === 0);
}

// Reconstruct each transition from two pinned native observations. Only the
// three runtime identities of the single newly active reader may change.
function verifyRecoveryCensus(r, policy, source, second, inventory, terminals, state) {
  const {gate, order, expected, pending, identities, worker} = state;
  const container = order[r.index];
  const position = gate.stopped.indexOf(container);
  const before = r.stage === 'before', after = r.stage === 'after';
  const exited = r.stage === 'intent' ? null : {id: container, status: 'exited',
    terminal: gate.terminalClaims[position], finished: gate.finished[position]};
  check(same(r.exited, exited) && (exited === null || (position >= 0 && pending.has(container))) &&
    same(source.unknownReaders, []) && policy.unknownCount === 0 &&
    new Set(source.fleet.map(item => item.claim.namespace)).size === source.fleet.length);
  const prior = expected.carriers.find(c => c.id === container);
  const changedWorker = expected.priorWorker !== worker.activeClaimSha256;
  if (state.predecessor) {
    const current = source.fleet.find(item => item.container === worker.id);
    const {pin, namespace} = state.predecessor;
    if (changedWorker || (after && container === worker.id)) {
      check(current.claim.phase === 'ACTIVE' && current.claim.previousSha256 === pin &&
        current.claim.namespace !== namespace && current.claimSha256 === inventory.priorWorker);
    } else check(current.claim.phase === 'QUIESCENT' && current.claimSha256 === pin);
  }
  if ((before || after) && container !== worker.id && changedWorker) {
    const workerSha256 = expected.priorWorker;
    const {image, service} = prior;
    const active = source.fleet.find(item => item.container === worker.id);
    check(!pending.has(worker.id) && active.service === 'backend' && active.running === true &&
      active.health === 'healthy' && active.claim.phase === 'ACTIVE' && active.claim.role === 'standalone' &&
      active.claimSha256 === workerSha256 && inventory.priorWorker === workerSha256 &&
      inventory.carriers.find(item => item.id === worker.id)?.activeClaimSha256 === workerSha256);
    const bytes = Buffer.from(JSON.stringify({container, format: 'sabalan-api-rebind/v1', image, service, workerSha256}) + '\n');
    const pin = sha(bytes);
    if (before) {
      // watchApiRebind publishes only after this decision. The policy
      // commits to exact bytes, never to an already published grant.
      check(r.rebindWorkerSha256 === workerSha256 && policy.rebindGrantSha256 === pin &&
        !Object.hasOwn(source, 'rebindGrantSha256') && !state.grants.has(container));
      state.grants.set(container, pin);
    } else {
      // Both independently pinned observations must now report the grant
      // committed by the archived, signed before step. No second grant.
      const api = source.fleet.find(item => item.container === container);
      check(!Object.hasOwn(r, 'rebindWorkerSha256') && !Object.hasOwn(policy, 'rebindGrantSha256') &&
        state.grants.get(container) === pin && source.rebindGrantSha256 === pin &&
        api.claim.phase === 'ACTIVE' && api.claim.workerSha256 === workerSha256);
    }
  } else check(!Object.hasOwn(r, 'rebindWorkerSha256') && !Object.hasOwn(policy, 'rebindGrantSha256') &&
    !Object.hasOwn(source, 'rebindGrantSha256'));
  if (after) {
    const current = inventory.carriers.find(c => c.id === container);
    if (container !== worker.id && !changedWorker) {
      const terminal = state.gateFleet.find(item => item.container === container).claim;
      const active = source.fleet.find(item => item.container === container).claim;
      verifyApiReturn(terminal,gate.terminalClaims[position],active,worker.activeClaimSha256);
    }
    const started = Date.parse(source.fleet.find(item => item.container === container).startedAt);
    check(pending.delete(container) && (!changedWorker || state.grants.has(container)) &&
      started > state.last && started <= source.observedAt);
    for (const key of ['activeClaimSha256','instanceSha256','lifetimeSha256']) {
      check(digest(current[key]) && !identities.has(current[key]));
      identities.add(current[key]);
      prior[key] = current[key];
    }
    if (container === worker.id) expected.priorWorker = current.activeClaimSha256;
    else if (prior.health === 'maintenance-closed') {
      check(current.status === 'running' && current.health === prior.health);
    }
  }
  check(same(expected, inventory) && policy.workerSha256 === inventory.priorWorker &&
    same(policy.carrier, after ? prior : exited) && same(policy.remaining, [...pending]) &&
    terminals.size === pending.size);
  const descendants = [...pending].map(id => {
    const item = source.fleet.find(row => row.container === id);
    const i = gate.stopped.indexOf(id);
    check(terminals.get(item.service) === gate.terminalClaims[i] && Date.parse(item.finishedAt) === gate.finished[i]);
    return {service: item.service, container: id, namespace: item.claim.namespace, processes: []};
  });
  const quiet = {databaseOid: r.databaseOid, systemIdentifier: r.systemIdentifier,
    namespaces: descendants.map(row => row.namespace), sessions: [], preparedTransactions: []};
  if ((before || after) && container !== worker.id && changedWorker) {
    verifyRebindEvidence({r, policy, source, second, inventory, state, quiet, gateFleet:state.gateFleet});
  } else check(same(source.sqlQuiet, quiet));
  check(same(source.descendants, descendants));
}

// Root custody pins the complete ordered predecessor chain. A request cannot
// choose the evidence, skip a transition or supply its own previous decision.
function recoveryHistory(r, rows, policy, source, second, uid, capture, verifier) {
  const entry = rows.find(row => row.event === 'biometric-reader-inventory').details;
  const history = policy.history;
  const count = r.stage === 'intent' ? 1 : 2 + 2 * r.index + Number(r.stage === 'after');
  check(Array.isArray(history) && history.length === count && count <= 1 + 2 * entry.inventory.carriers.length &&
    history[0].operationId === r.gateOperationId);
  const operations = new Set([r.operationId, policy.drainOperationId]);
  const seen = new Set([entry.independentReadback]);
  let state;
  function observe(q, p, a, b, index) {
    check([p.validFrom,p.validUntil,p.readBackAt].every(Number.isSafeInteger) &&
      Date.now() + 30000 < p.validUntil && p.validUntil <= r.reviewExpiresAt &&
      p.command === r.command && p.heartbeat === r.heartbeat && a.pid === source.pid && a.birth === source.birth &&
      same(p.manifest, policy.manifest) && !seen.has(p.independentReadback) &&
      ['deploymentJournalSha256','inventorySha256','rollbackInventory','recoveryReadySha256','recoveryHandoff',
        'drainIntentSha256','drainOperationId','drainDecisionSha256','sessionPath','executorSha256',
        'readerRecoveryExecutorSha256'].every(key => p[key] === policy[key]) &&
      a.executorSha256 === p.executorSha256 && a.drainIntentSha256 === p.drainIntentSha256 &&
      ['rebindWriterSha256','recoveryExecutorSha256'].every(k=>
        a[k] === p[k] && p[k] === policy[k] && p[k] === policy.manifest.earlyRecovery));
    seen.add(p.independentReadback);
    if (!index) {
      const {format, kind, operationId, ...binding} = q;
      check(!Object.hasOwn(p, 'rebindGrantSha256') && !Object.hasOwn(a, 'rebindGrantSha256') &&
        a.recoveryIntentSha256 === null);
      readerObservations(q, rows, p, a, b);
      const admission = priorDrain(q, rows, p, a, custody + '/' + operationId, uid, capture, verifier);
      check(digest(admission) && !seen.has(admission));
      seen.add(admission);
      const {inventory, inventorySha256, rollbackInventory} = entry;
      const worker = inventory.carriers.find(c => c.service === 'backend');
      const apis = p.stopped.filter(id => id !== worker.id);
      const order = p.stopped.includes(worker.id) ? [worker.id, ...apis] : apis;
      const {deploymentId, releaseId, targetCommit, heartbeat, maintenanceSha256} = q;
      const {drainIntentSha256, recoveryReadySha256, recoveryHandoff, independentReadback} = p;
      const intent = Buffer.from(JSON.stringify({format: 'sabalan-biometric-reader-recovery-intent/v1',
        deploymentId, releaseId, targetCommit, heartbeat, maintenanceSha256, inventorySha256, rollbackInventory,
        drainIntentSha256, recoveryReadySha256, recoveryHandoff, independentReadback, order}) + '\n');
      // Pin the exact native bytes including LF. The journal's terminal
      // hash covers a different serialization and cannot prove succession.
      const retired = a.fleet.find(item => item.container === worker.id);
      const predecessor = p.stopped.includes(worker.id)
        ? {pin: retired.claimSha256, namespace: retired.claim.namespace} : null;
      state = {gate: p, gateFleet:structuredClone(a.fleet), worker, predecessor, order, intent, binding, expected: structuredClone(inventory),
        pending: new Set(p.stopped), grants: new Map(), identities: new Set(inventory.carriers.flatMap(c =>
          [c.activeClaimSha256,c.instanceSha256,c.lifetimeSha256]))};
    } else {
      const stage = index === 1 ? 'intent' : index % 2 ? 'after' : 'before';
      check(q.stage === stage && q.index === Math.floor((index - 2) / 2) && q.index < state.order.length &&
        q.gateOperationId === r.gateOperationId && q.previousReadback === state.previous &&
        q.recoveryIntentSha256 === sha(state.intent) && p.validUntil <= state.until &&
        p.validFrom >= state.last && p.observedAt > state.last &&
        Object.keys(state.binding).every(key => q[key] === state.binding[key]) &&
        ['inventorySha256','rollbackInventory','recoveryReadySha256','recoveryHandoff','drainIntentSha256']
          .every(key => q[key] === p[key]) &&
        ['stage','index','previousReadback','recoveryIntentSha256'].every(key => q[key] === p[key]));
      if (stage === 'intent') check(a.recoveryIntentSha256 === null);
      else {
        const bytes = capture(custody + '/' + q.operationId + '/reader-recovery-step.intent.json', 0, 0o400, 65536);
        check(bytes.equals(state.intent) && a.recoveryIntentSha256 === q.recoveryIntentSha256 &&
          Number.isSafeInteger(a.recoveryIntentWrittenAt) && a.recoveryIntentWrittenAt >= state.intentAt &&
          a.recoveryIntentWrittenAt <= a.observedAt);
        state.written ??= a.recoveryIntentWrittenAt;
        check(state.written === a.recoveryIntentWrittenAt);
      }
      readerObservations(q, rows, p, a, b, state);
      if (stage === 'intent') state.intentAt = p.readBackAt;
    }
    state.last = p.readBackAt;
    state.until = p.validUntil;
    state.previous = p.independentReadback;
  }
  for (const [index, item] of history.entries()) {
    const {operationId, policySha256, decisionSha256} = item;
    const kind = index ? 'reader-recovery-step' : 'installation-gate';
    check([operationId,policySha256,decisionSha256].every(digest) && !operations.has(operationId));
    operations.add(operationId);
    const base = custody + '/' + operationId;
    directory(base, 0);
    const pinned = (name, pin) => {
      const bytes = capture(base + '/' + kind + '.' + name + '.json', 0, 0o400, 65536);
      check(sha(bytes) === pin);
      return json(bytes);
    };
    const p = pinned('policy', policySha256);
    if (index) check(same(p.history, history.slice(0, index)));
    const prefix = storage + '/' + operationId + '-' + kind;
    const raw = capture(prefix + '.json', uid, 0o600, 65536);
    const q = json(raw);
    const a = pinned('source', p.sourceSha256);
    check(p.format === policy.format && p.target === 'production' && p.operationId === operationId &&
      p.kind === kind && p.requestSha256 === sha(raw) && q.operationId === operationId && q.kind === kind &&
      q.format === r.format && q.command === r.command);
    const envelope = json(capture(prefix + '.signed', uid, 0o600, 65536));
    const decision = verifier.verify(envelope);
    const {format, kind: selector, operationId: op, ...binding} = q;
    const proof = decision.proof;
    check(sha(JSON.stringify(decision)) === decisionSha256 && decision.approved === true &&
      decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind &&
      decision.requestSha256 === sha(raw) && proof.operationId === operationId && proof.target === 'production' &&
      proof.format === 'sabalan-biometric-' + kind + '/v1' && same(proof.binding, binding) &&
      Object.hasOwn(proof, 'rebindGrantSha256') === Object.hasOwn(q, 'rebindWorkerSha256') &&
      ['heartbeat','recoveryIntentSha256','stage','index','previousReadback'].every(key =>
        !Object.hasOwn(proof, key) || proof[key] === q[key]) &&
      proof.independentAdmission === q.approvalSha256 && proof.expiresAt === p.validUntil &&
      proof.validFrom === p.validFrom && ['sourceSha256','independentReadback','observedAt','readBackAt',
        'recoveryHandoff','unknownCount', ...(index ? ['workerSha256','remaining','carrier','rebindGrantSha256'] :
          ['heartbeat','rollbackReleaseSetSha256','remainingDescendants','remainingSessions','preparedTransactions',
            'manifest','stopped','finished','terminalClaims','drainOperationId','drainDecisionSha256','drainIntentSha256','inventorySha256',
            'rollbackInventory','recoveryReadySha256','executorSha256','descendantClosureSha256','sqlQuietSha256'])]
        .every(key => same(proof[key], p[key])));
    gateRequest(q, p, a);
    gateCut(q, rows, p, a, null);
    observe(q, p, a, pinned('readback', p.independentReadback), index);
  }
  observe(r, policy, source, second, count);
}

function gateCut(r, rows, policy, source, restore) {
  const capturing = beforeDrain(r);
  const preparing = r.command === 'installation-prepare';
  const early = r.kind === 'early-interruption' && r.phase === 'REMOTE_CHECKPOINT_VERIFIED';
  const phases = rows.filter(row => row.event === 'phase-transition');
  const expected = ['TRAFFIC_BLOCKED'];
  if (!capturing) expected.push('SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED');
  if (!capturing && !preparing && !early) expected.push('MUTATION_STARTED');
  const tail = rows.at(-1), first = rows[0];
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  const images = first.details.maintenanceImages;
  check(images.planSha256 === r.maintenanceSha256 && images.content.applicationCommit === r.targetCommit &&
    typeof source.controlImage === 'string' && /^sha256:[a-f0-9]{64}$/.test(source.controlImage) &&
    images.content.images.backend.image === source.controlImage &&
    same(images.content.target, {composeFile: 'docker-compose.prod.yml', qaPlanSha256: null}) &&
    (!Object.hasOwn(first.details, 'rollbackRuntimeBackendImage') ||
      first.details.rollbackRuntimeBackendImage === source.rollbackReleaseSet.backend));
  check(first.event === 'deployment-prepared' && !Object.hasOwn(first.details, 'protectedConfigurationRequired') &&
    !Object.hasOwn(first.details, 'protectedConfiguration') && cuts.length === Number(!preparing && !capturing) &&
    same(phases.slice(-expected.length).map(row => row.phase), expected) &&
    rows.every(row => row.deploymentId === r.deploymentId &&
      !['ROLLBACK_STARTED','RELEASE_STARTED','TRAFFIC_OPENED'].includes(row.phase) &&
      row.event !== 'protected-configuration-verified' &&
      (!row.event.startsWith('biometric-installation-') || row.event === 'biometric-installation-prepared')) &&
    tail.event === 'lease-heartbeat' && tail.phase === r.phase && tail.hash === r.heartbeat &&
    Date.parse(tail.details.leaseExpiresAt) === r.reviewExpiresAt);
  const inventories = rows.filter(row => row.event === 'biometric-reader-inventory');
  if (capturing) {
    check(inventories.length === Number(r.command !== 'installation-inventory') &&
      phases.filter(row => row.phase === 'TRAFFIC_BLOCKED').length === 1 &&
      rows.every(row => row.event !== 'biometric-readers-drained' &&
        ['PREFLIGHT','LEASE_ACQUIRED','MAINTENANCE_REQUESTED','TRAFFIC_BLOCKED'].includes(row.phase)));
    if (!inventories.length) return;
  }
  const {legacyCheckpoint, rollbackInventory, independentReadback} = capturing ? policy : restore.legacy;
  if (capturing) {
    const event = inventories[0];
    const prior = rows[event.sequence - 2];
    check(inventories.length === 1 && event.phase === 'TRAFFIC_BLOCKED' &&
      prior.event === 'lease-heartbeat' && prior.phase === event.phase && prior.hash === event.previousHash &&
      Date.parse(event.at) >= Date.parse(prior.at) && Date.parse(event.at) < Date.parse(prior.details.leaseExpiresAt) &&
      event.sequence > phases.find(row => row.phase === 'TRAFFIC_BLOCKED').sequence &&
      event.sequence < tail.sequence &&
      event.details.rollbackInventory === rollbackInventory && digest(event.details.independentReadback) &&
      event.details.inventorySha256 === policy.inventorySha256 &&
      event.details.inventorySha256 === sha(JSON.stringify(event.details.inventory)) &&
      event.details.inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
      ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256']
        .every(key => event.details.inventory[key] === r[key]) &&
      event.details.inventory.previousBackend === source.rollbackReleaseSet.backend &&
      event.details.inventory.candidateBackend === source.controlImage &&
      event.details.inventory.heartbeat === event.previousHash);
    return;
  }
  checkClosedReaders(r, rows, policy, source, restore);
  const inventory = inventories[0].details.inventory;
  check(inventory.previousBackend === source.rollbackReleaseSet.backend && inventory.candidateBackend === source.controlImage &&
    inventory.maintenanceSha256 === r.maintenanceSha256 && inventory.rollbackReleaseSetSha256 === r.rollbackReleaseSetSha256);
  check([legacyCheckpoint, rollbackInventory, independentReadback].every(digest) &&
    same(policy.legacy, {legacyCheckpoint, rollbackInventory, independentReadback}) &&
    same(restore.legacy, policy.legacy) && source.legacyCheckpoint === legacyCheckpoint &&
    source.rollbackInventory === rollbackInventory && restore.recoveryHandoff === policy.recoveryHandoff &&
    restore.format === 'sabalan-biometric-restore-readiness/v1' && restore.operationId === r.operationId &&
    restore.requestSha256 === policy.requestSha256 && digest(restore.initialMemberSha256) &&
    restore.initialMemberSha256 === source.initialMemberSha256);
  if (!preparing) {
    const cut = cuts[0];
    check(cut.hash === r.installation && cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
      cut.sequence > phases.at(early ? -1 : -2).sequence && cut.sequence < (early ? tail : phases.at(-1)).sequence &&
      same(cut.details, {format: 'sabalan-biometric-installation/v1', releaseId: r.releaseId,
        targetCommit: r.targetCommit, legacyCheckpoint, rollbackInventory, independentReadback}));
  }
}

// The independent owner must authenticate the previous decision before pinning
// its exact envelope. A transfer-side "approved" field alone proves nothing.
function priorGate(r, policy, source, root, uid, capture, verifier) {
  const {completed, stagedFleetSha256, format, kind, operationId, ...binding} = r;
  const prefix = storage + '/' + operationId + '-installation-gate';
  const prior = capture(prefix + '.json', uid, 0o600, 65536);
  const envelope = capture(prefix + '.signed', uid, 0o600, 65536);
  const original = json(capture(root + '/installation-gate.policy.json', 0, 0o400, 16384));
  check(same(json(prior), {format, kind: 'installation-gate', operationId, ...binding}) &&
    sha(prior) === original.requestSha256 && sha(envelope) === policy.gateDecisionSha256 &&
    original.kind === 'installation-gate' && original.operationId === operationId &&
    original.target === 'production' && original.format === policy.format &&
    original.recoveryHandoff === policy.recoveryHandoff && same(original.manifest, policy.manifest) &&
    original.closureSha256 === r.closureSha256 && original.recoveryReadySha256 === policy.recoveryReadySha256 &&
    original.rollbackReleaseSetSha256 === policy.rollbackReleaseSetSha256 && same(original.legacy, policy.legacy) &&
    original.deploymentJournalSha256 === policy.deploymentJournalSha256 &&
    Number.isSafeInteger(original.validFrom) && Number.isSafeInteger(original.validUntil) &&
    original.validFrom <= Date.now() && policy.validUntil <= original.validUntil &&
    original.validUntil <= r.reviewExpiresAt);
  const archived = JSON.parse(envelope.toString('utf8'));
  const decision = verifier.verify(archived);
  const p = decision.proof;
  check(decision.format === 'sabalan-biometric-independent/v1' && decision.kind === 'installation-gate' &&
    decision.approved === true && decision.requestSha256 === sha(prior) && p.operationId === operationId &&
    p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
    same(p.binding, binding) && p.independentAdmission === r.approvalSha256 &&
    p.closureSha256 === r.closureSha256 && p.recoveryReadySha256 === policy.recoveryReadySha256 &&
    p.recoveryHandoff === policy.recoveryHandoff && same(p.manifest, policy.manifest) &&
    p.rollbackReleaseSetSha256 === policy.rollbackReleaseSetSha256 && Number.isSafeInteger(p.expiresAt) &&
    Number.isSafeInteger(p.validFrom) && p.validFrom >= original.validFrom && p.validFrom <= Date.now() &&
    policy.validUntil <= p.expiresAt && p.expiresAt <= original.validUntil &&
    Object.keys(policy.legacy).every(key => p[key] === policy.legacy[key]));
  const bytes = capture(root + '/installation-gate.source.json', 0, 0o400, 65536);
  check(sha(bytes) === original.sourceSha256);
  const before = json(bytes);
  gateRequest(json(prior), original, before);
  if (kind === 'installation-staged') {
    check(digest(original.workerDefinitionSha256) &&
      original.workerDefinitionSha256 === policy.workerDefinitionSha256 &&
      p.readerRecovery?.workerDefinitionSha256 === original.workerDefinitionSha256 &&
      sha(JSON.stringify(p.readerRecovery)) === original.recoveryReadySha256 &&
      p.readerRecovery.inventorySha256 === original.inventorySha256 &&
      p.initialMemberSha256 === source.initialMemberSha256 && p.binding.workerReference === r.workerReference);
    // Container IDs change on recreation. Account for each drained service
    // exactly once and keep every retained API on its original image.
    const remaining = new Map(source.fleet.map(item => [item.service, item]));
    const ids = new Set(source.fleet.map(item => item.container));
    check(Array.isArray(before.fleet) && before.fleet.length === remaining.size);
    for (const old of before.fleet) {
      const next = remaining.get(old.service);
      check(next && remaining.delete(old.service) && digest(old.container) && !ids.has(old.container) &&
        old.registry === 'absent' && old.state.status === 'exited' && old.state.pid === 0 &&
        old.state.running === false && old.role === next.role && old.buildId === next.buildId &&
        old.image === (old.service === 'backend' ? source.rollbackReleaseSet.backend : next.image));
      ids.add(old.container);
    }
    check(!remaining.size);
  } else check(same(before.fleet, source.fleet) && p.stagedOperationId === policy.stagedOperationId &&
    p.stagedFleetSha256 === policy.stagedFleetSha256 && original.stagedOperationId === policy.stagedOperationId &&
    original.stagedFleetSha256 === policy.stagedFleetSha256);
  check(['cut','pid','birth','initialMemberSha256','rollbackInventory','legacyCheckpoint','controlImage','rollbackReleaseSet']
    .every(key => same(before[key], source[key])));
}

// Staging and initialization run under successive owners. Authenticate the
// archived decision as history only. Today's lease, policy and observations
// must independently qualify the same never-started fleet.
function priorStagedFleet(r, rows, policy, source, uid, capture, verifier, returning) {
  const operationId = policy.stagedOperationId;
  check(digest(operationId) && operationId !== r.operationId && digest(policy.stagedFleetSha256));
  const root = custody + '/' + operationId;
  directory(root, 0);
  const kind = 'installation-staged';
  const prefix = storage + '/' + operationId + '-' + kind;
  const raw = capture(prefix + '.json', uid, 0o600, 65536);
  const decision = verifier.verify(JSON.parse(capture(prefix + '.signed', uid, 0o600, 65536)));
  const prior = json(raw);
  const archived = json(capture(root + '/' + kind + '.policy.json', 0, 0o400, 16384));
  const bytes = capture(root + '/' + kind + '.source.json', 0, 0o400, 65536);
  const before = json(bytes);
  const {format, kind: selector, operationId: id, stagedFleetSha256, ...binding} = prior;
  check(format === r.format && selector === kind && id === operationId &&
    prior.command === 'installation-stage' && stagedFleetSha256 === policy.stagedFleetSha256 &&
    ['deploymentId','releaseId','targetCommit','phase','databaseOid','systemIdentifier','installation',
      'maintenanceSha256','approvalSha256','rollbackReleaseSetSha256','closureSha256'].every(key => prior[key] === r[key]) &&
    archived.kind === kind && archived.operationId === operationId && archived.requestSha256 === sha(raw) &&
    archived.sourceSha256 === sha(bytes) && ['format','target','sessionPath','recoveryHandoff','inventorySha256',
      'recoveryReadySha256','closureSha256','legacy','manifest'].every(key => same(archived[key], policy[key])));
  const index = rows.findIndex(row => row.hash === prior.heartbeat);
  check(index >= 0 && index < rows.length - 1 && rows.slice(index).every(row =>
    row.phase === 'MUTATION_STARTED' && row.event === 'lease-heartbeat') &&
    Date.parse(rows[index].details.leaseExpiresAt) === prior.reviewExpiresAt);
  const journalPrefix = rows.slice(0, index + 1).map(row => JSON.stringify(row) + '\n').join('');
  check(archived.deploymentJournalSha256 === sha(journalPrefix));
  const p = decision.proof;
  check(decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind &&
    decision.approved === true && decision.requestSha256 === sha(raw) &&
    p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
    p.operationId === operationId && same(p.binding, binding) && p.independentAdmission === r.approvalSha256 &&
    p.stagedFleetSha256 === stagedFleetSha256 && ['manifest','recoveryHandoff','inventorySha256',
      'recoveryReadySha256','closureSha256','rollbackReleaseSetSha256'].every(key => same(p[key], policy[key])) &&
    Object.keys(policy.legacy).every(key => p[key] === policy.legacy[key]) &&
    [archived.validFrom, archived.validUntil, p.validFrom, p.expiresAt].every(Number.isSafeInteger) &&
    p.validFrom >= archived.validFrom && p.validFrom <= Date.now() && p.validFrom < p.expiresAt &&
    p.expiresAt <= archived.validUntil && archived.validUntil <= prior.reviewExpiresAt);
  gateRequest(prior, archived, before);
  priorGate(prior, archived, before, root, uid, capture, verifier);
  const byContainer = fleet => [...fleet].sort((a,b) => a.container < b.container ? -1 : a.container > b.container ? 1 : 0);
  check(['pid','birth','controlImage','initialMemberSha256','rollbackReleaseSet'].every(key =>
    same(before[key], source[key])));
  if (returning) checkReturnPair({...returning,source,original:before.fleet,stagedFleetSha256});
  else check(same(byContainer(before.fleet),byContainer(source.fleet)));
  const inventory = rows.find(row => row.event === 'biometric-reader-inventory').details.inventory;
  check(enrollmentWorker(inventory, archived.validFrom).image === source.rollbackReleaseSet.backend);
  stagedReaders({...r, stagedFleetSha256}, policy, returning ? before : source);
  return prior.workerReference;
}

function gateCompletion(r, entries, source, restore, uid, capture) {
  const {operationId, recoveryReference, journalAnchor} = r.completed;
  check([operationId, recoveryReference, journalAnchor].every(digest) && operationId !== r.operationId &&
    same(r.completed, {operationId, recoveryReference, journalAnchor, installation: r.installation, generation: 1}) &&
    same(source.completed, r.completed) && same(Object.keys(restore.members), [recoveryReference]) &&
    digest(restore.independentReadback) && restore.independentReadback !== restore.legacy.independentReadback &&
    entries.length === 4);
  initialJournal({operationId, deploymentId: r.deploymentId, releaseId: r.releaseId,
    preparation: source.preparation}, entries.slice(0, 3), restore);
  const last = entries[3];
  check(source.preparation.reference === recoveryReference && last.hash === journalAnchor &&
    last.event === 'completed' && last.phase === 'BIOMETRIC_REGISTRY' && last.deploymentId === r.deploymentId &&
    same(last.details, {...entries[2].details, reference: recoveryReference}));
  const member = restore.members[recoveryReference];
  const {reference, ...details} = entries[1].details;
  const bytes = capture(incoming + '/' + recoveryReference + '.sabrec', uid, 0o600, 600000);
  check(reference === recoveryReference && !Object.hasOwn(details, 'deploymentId') &&
    member.bindingSha256 === sha(JSON.stringify({deploymentId: r.deploymentId, ...details})) &&
    member.recipient === 'remote-recovery' && member.size === bytes.length && sha(bytes) === recoveryReference);
  checkEnvelope(bytes);
}

// A classification can only retain the hold. Replay the independent journal
// and enumerate the transfer directory, including incomplete objects.
function checkEarly(r, rows, policy, source, restore, pinned, uid, capture) {
  const fields = ['format','kind','operationId','command','action','deploymentId','releaseId','targetCommit',
    'phase','generation','recoveryReference','leaseExpiresAt','heartbeat','journalAnchor','images','containers',
    'databaseOid','systemIdentifier','installation','closureSha256','maintenanceSha256','rollbackReleaseSetSha256','early'];
  const e = r.early;
  check(same(Object.keys(r).sort(), fields.sort()) && r.command === 'inspect-early-installation' &&
    r.action === 'verify' && id(r.deploymentId) && id(r.releaseId) && /^[a-f0-9]{40}$/.test(r.targetCommit) &&
    ['REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED'].includes(r.phase) &&
    [r.installation, r.maintenanceSha256, r.heartbeat, r.rollbackReleaseSetSha256].every(digest) &&
    r.generation === 0 && r.recoveryReference === null && source.generation === 0 && source.recoveryReference === null &&
    policy.maintenanceSha256 === r.maintenanceSha256 && source.maintenanceSha256 === r.maintenanceSha256 &&
    policy.rollbackReleaseSetSha256 === r.rollbackReleaseSetSha256 && source.maintenance === 'closed' &&
    digest(policy.recoveryHandoff) && source.recoveryHandoff === policy.recoveryHandoff &&
    source.priorEnrollment === 'absent' && source.preparation === null && source.journalAnchor === r.journalAnchor &&
    source.registry === (e.staged ? 'empty' : 'absent') && typeof e.staged === 'boolean' &&
    same(policy.early, e) && same(source.early, e) && same(Object.keys(e).sort(),
      ['history','independent','local','operationId','reference','staged','status']));
  checkRollbackImages(r, source);
  const cut = rows.find(row => row.hash === r.installation), prior = rows[cut.sequence - 2];
  check(prior.event === 'lease-heartbeat' && prior.phase === cut.phase &&
    Date.parse(cut.at) >= Date.parse(prior.at) && Date.parse(cut.at) < Date.parse(prior.details.leaseExpiresAt));
  if (r.phase === 'REMOTE_CHECKPOINT_VERIFIED') check(!e.staged && !rows.some(row => row.phase === 'MUTATION_STARTED'));
  if (e.staged) checkSource(r, source);
  else {
    const {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier, leaseExpiresAt} = r;
    check(source.format === 'sabalan-biometric-source-observation/v1' && source.target === 'production' &&
      same(source.cut, {deploymentId, releaseId, targetCommit, phase, databaseOid, systemIdentifier, leaseExpiresAt}) &&
      source.heartbeat === r.heartbeat && source.holder === 'sabalan-lock-' + deploymentId && source.advisoryId === 741936425 &&
      Number.isSafeInteger(source.pid) && source.pid > 0 && /^\d+\.\d{6}$/.test(source.birth) &&
      source.fleet.length && source.fleet.every(item => digest(item.container) && /^sha256:[a-f0-9]{64}$/.test(item.image) &&
        item.registry === 'absent') && same(source.fleet.map(item => item.container).sort(), r.containers) &&
      new Set(r.containers).size === r.containers.length && same([...new Set(source.fleet.map(item => item.image))].sort(), r.images));
  }
  const listing = () => {
    if (!fs.lstatSync(incoming, {throwIfNoEntry: false})) return null;
    check(directory(incoming, uid).dev === directory(storage, uid).dev);
    return fs.readdirSync(incoming).sort();
  };
  const names = listing();
  check(same(names, e.independent === null ? null : e.independent.map(file => file.name)));
  if (r.journalAnchor === null) {
    check(policy.registryJournalSha256 === null && e.status === 'no-registration' && e.operationId === null &&
      (!e.staged || (Array.isArray(e.local) && Array.isArray(names))) &&
      e.reference === null && e.history === null && (e.local === null || same(e.local, [])) &&
      (!names || !names.length) && same(restore.members, {}));
    return listing;
  }
  const entries = journal(pinned('registryJournalSha256', 'registry.jsonl', 65536));
  const events = entries.map(row => row.event);
  if (events.at(-1) === 'blocked') events.pop();
  check(e.staged && digest(e.operationId) && e.operationId !== r.operationId &&
    events.length > 0 && same(events, ['started','stored','prepared'].slice(0, events.length)) &&
    entries.at(-1).hash === r.journalAnchor && entries.every(row => row.deploymentId === r.deploymentId &&
      row.phase === 'BIOMETRIC_REGISTRY' && row.details.action === 'initialize' && row.details.previous === null &&
      id(row.details.actor) && row.details.actor === entries[0].details.actor && row.details.operationId === e.operationId &&
      row.details.releaseId === r.releaseId && (row.details.reference === undefined || row.details.reference === e.reference)));
  const request = e.operationId + '-installation.json', signed = e.operationId + '-installation.signed';
  const files = new Map();
  check(names.length <= 3 && names.includes(request) && names.includes(signed));
  for (const item of e.independent) {
    check(item.name === request || item.name === signed || /^[a-f0-9]{64}\.sabrec(?:\.uploading)?$/.test(item.name));
    const bytes = capture(incoming + '/' + item.name, uid, 0o600, 600000, true);
    check(same(item, {name: item.name, size: bytes.length, checksum: sha(bytes)}));
    files.set(item.name, bytes);
  }
  const original = json(files.get(request));
  const {early, maintenanceSha256, rollbackReleaseSetSha256, ...common} = r;
  const beat = rows.find(row => row.hash === original.heartbeat);
  check(beat.event === 'lease-heartbeat' && beat.phase === r.phase && beat.sequence > cut.sequence &&
    beat.sequence < rows.at(-1).sequence && Date.parse(beat.details.leaseExpiresAt) === original.leaseExpiresAt &&
    same(original, {...common, kind: 'installation', operationId: e.operationId, command: 'initialize', action: 'initialize',
      journalAnchor: null, heartbeat: beat.hash, leaseExpiresAt: original.leaseExpiresAt}));
  const envelope = JSON.parse(files.get(signed).toString('utf8'));
  const decision = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
  check(same(e.history, {installation: {requestSha256: sha(files.get(request)), decisionSha256: sha(JSON.stringify(decision))}}) &&
    decision.kind === 'installation' && decision.approved === true && decision.requestSha256 === sha(files.get(request)) &&
    decision.proof.operationId === e.operationId && decision.proof.installation === cut.hash &&
    decision.proof.closureSha256 === r.closureSha256 && decision.proof.recoveryReadySha256 === policy.recoveryReadySha256 &&
    decision.proof.initialMemberSha256 === restore.initialMemberSha256 &&
    same(e.local.find(item => item.name === request), e.independent.find(item => item.name === request)));
  const local = e.local.filter(item => item.name !== request);
  const remote = e.independent.filter(item => ![request, signed].includes(item.name));
  if (events.length === 1) {
    check(e.reference === null && same(restore.members, {}) && local.length <= 1 &&
      e.status === (local.length ? 'storage-incomplete' : 'started-incomplete'));
    if (local.length) {
      const file = local[0];
      check(digest(file.checksum) && Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= 600000 &&
        (file.name === file.checksum + '.sabrec' || /^[a-f0-9-]{36}\.pending$/.test(file.name)));
    }
    if (remote.length) check(local[0].name.endsWith('.sabrec') && (same(remote, local) ||
      (remote[0].name === local[0].name + '.uploading' && (remote[0].size < local[0].size ||
        (remote[0].size === local[0].size && remote[0].checksum === local[0].checksum)))));
  } else {
    const ref = e.reference;
    check(e.status === 'stored-unsealed' && digest(ref) && ref !== restore.legacy.legacyCheckpoint &&
      same(local, remote) && remote.length === 1 && remote[0].name === ref + '.sabrec' && remote[0].checksum === ref &&
      same(Object.keys(restore.members), [ref]) && entries[1].details.phase === 'initial' &&
      (events.length !== 3 || entries[2].details.reference === ref));
    const {reference, ...details} = entries[1].details;
    const member = restore.members[ref];
    check(reference === ref && !Object.hasOwn(details, 'deploymentId') && member.size === remote[0].size &&
      member.recipient === 'remote-recovery' && member.registryMemberSha256 === restore.initialMemberSha256 &&
      member.bindingSha256 === sha(JSON.stringify({deploymentId: r.deploymentId, ...details})));
    checkEnvelope(files.get(remote[0].name));
  }
  return listing;
}

function inspectInstallationGate(operationId, kind, root, uid, held, readerCommand) {
  const captured = [];
  function capture(...args) {
    const bytes = read(...args);
    captured.push({args, bytes});
    return bytes;
  }
  const prefix = storage + '/' + operationId + '-' + kind;
  const request = capture(prefix + '.json', uid, 0o600, 65536);
  const r = json(request);
  const early = kind === 'early-interruption';
  const expires = early ? r.leaseExpiresAt : r.reviewExpiresAt;
  const policyBytes = capture(root + '/' + kind + '.policy.json', 0, 0o400, 16384);
  const policy = json(policyBytes);
  const fresh = () => {
    const now = Date.now();
    check([policy.validFrom, policy.validUntil, expires].every(Number.isSafeInteger) &&
      policy.validFrom <= now && now < policy.validUntil && policy.validUntil <= expires &&
      expires > now + 30000);
  };
  fresh();
  check(r.format === 'sabalan-biometric-review/v1' && r.kind === kind && r.operationId === operationId &&
    policy.format === 'sabalan-biometric-review-policy/v1' && policy.target === 'production' &&
    policy.operationId === operationId && policy.kind === kind && policy.requestSha256 === sha(request));
  function pinned(key, suffix, limit = 65536) {
    const bytes = capture(root + '/' + kind + '.' + suffix, 0, 0o400, limit);
    check(sha(bytes) === policy[key]);
    return bytes;
  }
  const source = json(pinned('sourceSha256', 'source.json'));
  let listing;
  let verifier;
  let stage, second, preparation;
  if (!early) gateRequest(r, policy, source);
  if (r.command !== 'installation-preflight') {
    const rows = journal(pinned('deploymentJournalSha256', 'deployment.jsonl', 16 * 1024 ** 2));
    const capturing = beforeDrain(r) && !early;
    const restore = capturing ? null : json(pinned('restoreSha256', 'restore.json', 16384));
    gateCut(early ? {...r, reviewExpiresAt: expires} : r, rows, policy, source, restore);
    if (r.command === 'installation-prepare') {
      preparation = {...restore.legacy, initialMemberSha256:restore.initialMemberSha256,
        inventorySha256:policy.inventorySha256, closureSha256:r.closureSha256,
        recoveryReadySha256:policy.recoveryReadySha256, readerRecovery:restore.readerRecovery};
    }
    if (r.command === 'installation-stage') {
      // The reference is only a locator. The independent journal and policy
      // authenticate the definition. Reopen this exact object on both cuts.
      const dir = storage + '/erp-worker-recovery';
      check(directory(dir, uid).dev === directory(storage, uid).dev);
      const ciphertext = capture(dir + '/' + r.workerReference + '.sabrec', uid, 0o600, 600000);
      check(sha(ciphertext) === r.workerReference && source.workerReference === r.workerReference);
      checkEnvelope(ciphertext);
      const evidence = restore.readerRecovery;
      check(digest(policy.workerDefinitionSha256) &&
        evidence.workerDefinitionSha256 === policy.workerDefinitionSha256 &&
        sha(JSON.stringify(evidence)) === policy.recoveryReadySha256);
      const inventory = rows.find(row => row.event === 'biometric-reader-inventory').details.inventory;
      check(enrollmentWorker(inventory, policy.validFrom).image === source.rollbackReleaseSet.backend);
      stage = {inventory, ciphertext, initialMemberSha256:restore.initialMemberSha256, readerRecovery: structuredClone(evidence), recoveryReadySha256:policy.recoveryReadySha256,
        inventorySha256:policy.inventorySha256, closureSha256:r.closureSha256, ...restore.legacy};
    }
    if (capturing) {
      // Qualify the current operation without imposing a new execution
      // prerequisite on read-only replay of an archived drain decision.
      if (recovering(r) || r.command === 'installation-drain')
        check(policy.readerRecoveryExecutorSha256 === policy.manifest.earlyRecovery);
      second = json(pinned('independentReadback', 'readback.json'));
      if (r.command === 'installation-drained' || interruptedDrain(r)) verifier = admissionHistoryVerifier();
      if (recovering(r)) {
        // Only the locked automatic review can issue recovery. Its fixed
        // mandate and both native samples must pin the installed code.
        const m = json(capture('/etc/sabalan/biometric-admission/installation.json',0,0o400,16384));
        verifyRecoveryAuthority(m,source);
        verifyRecoveryAuthority(m,second);
        check(readerCommand === r.command && same(policy.manifest,m.manifest) &&
          ['approvalSha256','maintenanceSha256','deploymentId','releaseId','targetCommit',
            'systemIdentifier','databaseOid','rollbackReleaseSetSha256'].every(k=>r[k]===m[k]) &&
          policy.recoveryExecutorSha256 === m.executorSha256 && policy.rebindWriterSha256 === m.executorSha256 &&
          policy.validFrom >= m.validFrom && policy.validUntil <= m.validUntil);
      }
      if (kind === 'reader-recovery-step') recoveryHistory(r, rows, policy, source, second, uid, capture, verifier);
      else {
        readerObservations(r, rows, policy, source, second);
        if (r.command === 'installation-drained' || interruptedDrain(r))
          priorDrain(r, rows, policy, source, root, uid, capture, verifier);
        if (recovering(r)) check(source.recoveryIntentSha256 === null &&
          !Object.hasOwn(source, 'rebindGrantSha256') && !Object.hasOwn(policy, 'rebindGrantSha256'));
      }
    } else if (early) {
      if (r.journalAnchor === null) check(!fs.lstatSync(root + '/' + kind + '.registry.jsonl', {throwIfNoEntry: false}));
      listing = checkEarly(r, rows, policy, source, restore, pinned, uid, capture);
    }
    else {
      if (r.command === 'installation-initialize') {
        verifier = admissionHistoryVerifier();
        const ref = priorStagedFleet(r, rows, policy, source, uid, capture, verifier);
        check(ref === source.workerReference && digest(ref));
        preparation = {...restore.legacy,initialMemberSha256:restore.initialMemberSha256,
          inventorySha256:policy.inventorySha256,closureSha256:r.closureSha256,recoveryReadySha256:policy.recoveryReadySha256,
          stagedOperationId:policy.stagedOperationId,stagedFleetSha256:policy.stagedFleetSha256};
      }
      if (kind === 'installation-completion' || kind === 'installation-staged') {
        verifier ??= admissionHistoryVerifier();
        priorGate(r, policy, source, root, uid, capture, verifier);
      }
      if (kind === 'installation-completion') {
        gateCompletion(r, journal(pinned('registryJournalSha256', 'registry.jsonl', 65536)), source, restore, uid, capture);
        preparation.completed = r.completed;
        preparation.independentReadback = restore.independentReadback;
      } else check(same(restore.members, {}));
    }
  }
  for (const {args, bytes} of captured) check(read(...args).equals(bytes));
  if (verifier) verifier.current();
  if (early) check(listing && same(listing(), r.early.independent === null ? null : r.early.independent.map(file => file.name)));
  check(!fs.lstatSync(prefix + '.signed', {throwIfNoEntry: false}) && same(storageLock(), held));
  fresh();
  if (recovering(r)) check(readerCommand === r.command && policy.validUntil > Date.now()+30000);
  if (readerCommand) check(r.command === readerCommand && second);
  if (kind === 'reader-recovery-step' || kind === 'installation-completion' || kind === 'installation-staged' || (kind === 'installation-gate' && (r.command === 'installation-preflight' || stage || preparation || readerCommand))) {
    // Keep these facts inside the lock owner. No decision or authorization
    // is inferred from the request or the existence of a policy file.
    const binding = {...r};
    for (const key of ['format', 'kind', 'operationId']) delete binding[key];
    if (kind === 'installation-staged') delete binding.stagedFleetSha256;
    if (kind === 'installation-completion') delete binding.completed;
    const base = Object.freeze({operationId, kind, requestSha256:sha(request),
      policySha256:sha(policyBytes), sourceSha256:policy.sourceSha256,
      binding:Object.freeze(binding), manifest:Object.freeze(policy.manifest),
      recoveryHandoff:policy.recoveryHandoff, rollbackReleaseSetSha256:policy.rollbackReleaseSetSha256,
      validFrom:policy.validFrom, expiresAt:policy.validUntil, ...stage, ...preparation,
      ...(kind === 'installation-staged' ? {stagedFleetSha256:policy.stagedFleetSha256} : {})});
    if (recovering(r)) {
      const fields = ['inventorySha256','rollbackInventory','independentReadback','observedAt','readBackAt',
        'heartbeat','executorSha256','recoveryReadySha256','drainIntentSha256','drainOperationId','drainDecisionSha256','unknownCount',
        'recoveryExecutorSha256','rebindWriterSha256'];
      if (kind === 'installation-gate') fields.push('terminalClaims','stopped','finished','descendantClosureSha256',
        'sqlQuietSha256','remainingDescendants','remainingSessions','preparedTransactions');
      else fields.push('stage','index','previousReadback','recoveryIntentSha256','workerSha256','remaining','carrier',
        ...(Object.hasOwn(policy,'rebindGrantSha256')?['rebindGrantSha256']:[]));
      check(fields.every(k=>Object.hasOwn(policy,k)) && source.readerRecovery.workerDefinitionSha256 === policy.workerDefinitionSha256);
      return Object.freeze({...base,...Object.fromEntries(fields.map(k=>[k,policy[k]])),readerRecovery:source.readerRecovery});
    }
    if (readerCommand === 'installation-drained') {
      check(policy.readerRecoveryExecutorSha256 === policy.manifest.earlyRecovery &&
        digest(policy.workerDefinitionSha256) && source.readerRecovery.workerDefinitionSha256 === policy.workerDefinitionSha256);
      const fields = ['inventorySha256','rollbackInventory','independentReadback','observedAt','readBackAt',
        'heartbeat','executorSha256','recoveryReadySha256','drainIntentSha256','drainOperationId','drainDecisionSha256','terminalClaims',
        'descendantClosureSha256','sqlQuietSha256','remainingDescendants','remainingSessions','preparedTransactions'];
      return Object.freeze({...base, ...Object.fromEntries(fields.map(key=>[key,policy[key]])),
        readerRecovery:source.readerRecovery});
    }
    return readerCommand ? readerProposal({base, policy, source, second}) : base;
  }
}

// A completed cut must be observed under a new interruption policy. Replay
// the signed installation only at its original journal prefix and timestamp.
function interruptedWorker(r, rows, policy, source, restore, uid, receipt) {
  const {preparation, evidence, status} = r.interruption;
  const {operationId, reference} = preparation;
  const outer = policy.completionOperationId;
  const beat = rows[receipt.sequence - 2];
  const at = Date.parse(receipt.at);
  const completed = {installation:r.installation, operationId, generation:1,
    recoveryReference:reference, journalAnchor:r.journalAnchor};
  const {independentReadback} = receipt.details;
  check(r.kind === 'interruption' && r.command === 'inspect-installation' && r.action === 'verify' &&
    r.generation === 1 && r.recoveryReference === reference && status === 'committed' &&
    evidence.writer === operationId && evidence.linkedTemporary === false && digest(evidence.remoteSha256) &&
    rows.every(row => !row.event.startsWith('biometric-installation-') ||
      row.event === 'biometric-installation-prepared' || row === receipt) &&
    receipt.phase === 'MUTATION_STARTED' && beat.event === 'lease-heartbeat' && beat.phase === receipt.phase &&
    beat.sequence > rows.find(row => row.hash === r.installation).sequence &&
    Date.parse(beat.at) <= at && at < Date.parse(beat.details.leaseExpiresAt) &&
    rows.slice(receipt.sequence).every(row => row.phase === receipt.phase && row.event === 'lease-heartbeat') &&
    policy.validFrom >= Date.parse(rows.at(-1).at) && policy.validUntil > Date.now() + 30000 &&
    digest(outer) && new Set([outer, operationId, r.operationId, policy.stagedOperationId]).size === 4 &&
    digest(independentReadback) && independentReadback !== restore.legacy.independentReadback &&
    same(receipt.details, {format:'sabalan-biometric-installation-completed/v1', releaseId:r.releaseId,
      targetCommit:r.targetCommit, ...completed, independentReadback}));

  const verifier = admissionHistoryVerifier();
  const files = [];
  function capture(...args) {
    const bytes = read(...args);
    files.push({args, bytes});
    return bytes;
  }
  const installation = capture(incoming + '/' + operationId + '-installation.json', uid, 0o600, 65536);
  check(sha(installation) === evidence.requestSha256 && json(installation).heartbeat === beat.hash);
  const root = custody + '/' + outer;
  directory(root, 0);
  const kind = 'installation-completion';
  const prefix = storage + '/' + outer + '-' + kind;
  const raw = capture(prefix + '.json', uid, 0o600, 65536);
  const request = json(raw);
  const signed = verifier.verify(JSON.parse(capture(prefix + '.signed', uid, 0o600, 65536)));
  const archived = json(capture(root + '/' + kind + '.policy.json', 0, 0o400, 16384));
  const observed = capture(root + '/' + kind + '.source.json', 0, 0o400, 65536);
  const before = json(observed);
  const original = rows.slice(0, receipt.sequence - 1);
  const p = signed.proof;
  const {format, kind: selector, operationId: id, completed: result, ...binding} = request;
  check(format === r.format && selector === kind && id === outer && request.command === 'installation-initialize' &&
    same(result, completed) && same(before.completed, completed) && same(before.preparation, preparation) &&
    request.heartbeat === beat.hash && request.reviewExpiresAt === Date.parse(beat.details.leaseExpiresAt) &&
    ['deploymentId','releaseId','targetCommit','phase','databaseOid','systemIdentifier','installation','closureSha256']
      .every(key => request[key] === r[key]) &&
    request.maintenanceSha256 === rows[0].details.maintenanceImages.planSha256 &&
    request.rollbackReleaseSetSha256 === restore.readerRecovery.rollbackReleaseSetSha256 &&
    archived.kind === kind && archived.operationId === outer && archived.format === policy.format &&
    archived.target === policy.target && archived.requestSha256 === sha(raw) && archived.sourceSha256 === sha(observed) &&
    archived.deploymentJournalSha256 === sha(original.map(row => JSON.stringify(row) + '\n').join('')) &&
    archived.registryJournalSha256 === policy.registryJournalSha256 &&
    same(archived.legacy, restore.legacy) && before.initialMemberSha256 === restore.initialMemberSha256 &&
    signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
    signed.kind === kind && signed.requestSha256 === sha(raw) && p.operationId === outer &&
    p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
    same(p.binding, binding) && same(p.completed, completed) && p.independentReadback === independentReadback &&
    p.independentAdmission === request.approvalSha256 &&
    ['stagedOperationId','stagedFleetSha256','recoveryReadySha256','closureSha256','recoveryHandoff','rollbackReleaseSetSha256']
      .every(key => p[key] === archived[key] && p[key] === policy[key]) &&
    archived.inventorySha256 === policy.inventorySha256 &&
    same(before.rollbackReleaseSet, source.rollbackReleaseSet) &&
    [archived.validFrom, archived.validUntil, p.validFrom, p.expiresAt].every(Number.isSafeInteger) &&
    archived.validFrom <= p.validFrom && p.validFrom <= at && at < p.expiresAt &&
    p.expiresAt <= archived.validUntil && archived.validUntil <= request.reviewExpiresAt);
  gateRequest(request, archived, before);
  priorGate(request, archived, before, root, uid, capture, verifier);
  const workerReference = priorStagedFleet(request, original, archived, before, uid, capture, verifier);
  check(digest(workerReference) && workerReference === policy.workerReference && workerReference !== reference &&
    digest(policy.workerDefinitionSha256) && policy.workerDefinitionSha256 === restore.readerRecovery.workerDefinitionSha256 &&
    source.controlImage === before.controlImage && source.pid === before.pid && source.birth === before.birth &&
    source.initialMemberSha256 === before.initialMemberSha256);
  stagedReaders({...r, stagedFleetSha256:policy.stagedFleetSha256}, policy, source);
  const dir = storage + '/erp-worker-recovery';
  check(directory(dir, uid).dev === directory(storage, uid).dev);
  const ciphertext = capture(dir + '/' + workerReference + '.sabrec', uid, 0o600, 600000);
  check(sha(ciphertext) === workerReference);
  checkEnvelope(ciphertext);
  for (const {args, bytes} of files) check(read(...args).equals(bytes));
  verifier.current();
  const inventory = rows.find(row => row.event === 'biometric-reader-inventory').details.inventory;
  return {kind:r.kind, operationId:r.operationId, requestSha256:policy.requestSha256,
    binding:{...r, workerReference, maintenanceSha256:request.maintenanceSha256,
      rollbackReleaseSetSha256:request.rollbackReleaseSetSha256},
    completionHash:receipt.hash, inventory, ciphertext, readerRecovery:restore.readerRecovery,
    inventorySha256:policy.inventorySha256, recoveryReadySha256:policy.recoveryReadySha256,
    closureSha256:r.closureSha256, initialMemberSha256:restore.initialMemberSha256, ...restore.legacy};
}

function registrationFacts({r, rows, registry, policy, source, restore, archive, uid, policySha256}) {
  const {kind, operationId, format, preparation, currentBackup, ...registration} = r;
  const {deploymentId, releaseId, targetCommit, generation, recoveryReference, journalAnchor} = r;
  const current = {generation, recoveryReference};
  const prior = archive.slice(0,-4), beat = prior.at(-1), original = 'deploy-' + releaseId;
  const prefix = registry.slice(0,7);
  const prepared = kind === 'registration-prepared';
  check(r.command === 'register-pc03' && r.action === 'add' && id(r.actor) &&
    r.workstationId === 'SABALAN-ACCOUNTING-PC03' && generation === 1 && deploymentId !== original &&
    r.phase === 'LEASE_ACQUIRED' && policy.archiveSha256 === r.archiveSha256 &&
    [r.bindingSha256,r.archiveSha256,r.maintenanceSha256,policy.independentAdmission].every(digest) &&
    same(policy.registration, registration) && same(source.registration, registration) &&
    source.registryJournalSha256 === policy.registryJournalSha256 &&
    source.completedDeploymentId === original && source.latestCompletedCommit === targetCommit &&
    archive.every(row => row.deploymentId === original) &&
    same(archive.slice(-4).map(row => [row.event,row.phase]), [
      ['phase-transition','TRAFFIC_OPENED'], ['lease-heartbeat','TRAFFIC_OPENED'],
      ['maintenance-deactivation-requested','TRAFFIC_OPENED'], ['deployment-finished','COMPLETED']]) &&
    Date.parse(archive.at(-1).at) <= Date.parse(rows[0].at) &&
    rows[0].event === 'deployment-prepared' && rows[0].phase === 'PREFLIGHT' &&
    rows[0].details.protectedConfigurationRequired === true &&
    same(rows[0].details.protectedConfiguration, current) &&
    same(rows[0].details.maintenanceImages, archive[0].details.maintenanceImages) &&
    rows[0].details.maintenanceImages.planSha256 === r.maintenanceSha256 &&
    rows.every(row => row.deploymentId === deploymentId) && rows.length >= 3 &&
    rows.slice(1).every((row,i) => row.phase === r.phase &&
      row.event === (i ? 'lease-heartbeat' : 'database-lease-acquired')) &&
    rows.at(-1).hash === r.heartbeat && Date.parse(rows.at(-1).details.leaseExpiresAt) === r.leaseExpiresAt);
  const {inventory,receipt} = generationOneBoundary({rows:prior, registry:prefix.slice(0,4), current});
  check(receipt.details.targetCommit === targetCommit && prefix[6].hash === journalAnchor);
  const historical = {deploymentId:original, releaseId, targetCommit, phase:beat.phase};
  verifyRegistrationFleet({inventory, historical, r, source});
  const carriers = source.fleet.map(({container:id,image,service,restartCount,state}) =>
    ({service,id,image,instanceSha256:sha(JSON.stringify([state.pid,state.startedAt,restartCount]))}));
  check(same(r.inventory.readers, inventory.details.inventory.readers.filter(row=>row.service !== 'backend')) &&
    same([...r.inventory.carriers].sort(byId),carriers.sort(byId)));
  function byId(a,b) { return a.id.localeCompare(b.id); }
  completedEnrollmentCheckpoint({registry:prefix, prefix:prefix.slice(0,4),
    session:{...historical,owner:prefix[0].details.actor}, evidence:{...current,journalAnchor},
    operation:prefix[4].details.operationId, binding:{...historical,...current,checkpointReference:prefix[5].details.reference},
    beat, now:Date.parse(archive.at(-4).at)});
  checkRegistry({...r, kind:'carrier'}, prefix);
  checkPc03Members(r, restore.members);
  const proof = {format:'sabalan-biometric-carriers/v1', target:'production', operationId, releaseId,
    recoveryReference, images:r.images, registration, preparation:preparation ?? null,
    encryptedBackup:prepared ? preparation.reference : recoveryReference,
    registryMemberSha256:prepared ? r.proposedMemberSha256 : r.currentMemberSha256,
    independentReadback:policy.sourceSha256, restore:policy.restoreSha256,
    independentAdmission:policy.independentAdmission, validFrom:policy.validFrom, expiresAt:policy.validUntil};
  if (prepared) {
    check(verifyPc03Journal(r, registry.slice(7), preparation) === currentBackup);
    const raw = read(incoming+'/'+operationId+'-registration.json', uid, 0o600, 65536);
    check(same(json(raw), {format,operationId,kind:'registration',...registration}) &&
      sha(raw) === policy.registrationRequestSha256);
    const signed = admissionHistoryVerifier().verify(json(read(incoming+'/'+operationId+'-registration.signed',uid,0o600,65536)));
    check(signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
      signed.requestSha256 === sha(raw) && signed.kind === 'registration' &&
      signed.proof.operationId === operationId && signed.proof.target === 'production' &&
      signed.proof.independentAdmission !== proof.independentAdmission &&
      signed.proof.independentReadback !== proof.independentReadback);
    verifyPc03Decision(signed.proof,registration,null,Date.now());
    Object.assign(proof,{currentBackup,currentMemberSha256:r.currentMemberSha256});
  } else check(registry.length === 7);
  verifyPc03Decision(proof,registration,preparation ?? null,Date.now());
  const {format:unused,kind:ignored,operationId:key,...binding} = r;
  return Object.freeze({operationId, kind, binding, requestSha256:policy.requestSha256, policySha256,
    sourceSha256:policy.sourceSha256, proof, expiresAt:proof.expiresAt});
}

// No path, expected checksum, approval flag or decision object is accepted
// from the caller. The two selectors locate a request and its separate custody.
function inspect(operationId, kind, readerCommand) {
  const gate = ['installation-gate','installation-staged','installation-completion','early-interruption',
    'reader-recovery-step'].includes(kind);
  const inspecting = kind === 'interruption' || kind === 'pointer-recovery';
  const installing = kind === 'installation' || kind === 'initial' || inspecting;
  const registering = kind === 'registration' || kind === 'registration-prepared';
  check(digest(operationId) && (registering || gate || installing || ['carrier','deployment','compose'].includes(kind)));
  const held = storageLock();
  const uid = Number(execFileSync('/usr/bin/id', ['-u', 'sabalan-backup'], {
    env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'}, timeout: 2000, stdio: ['ignore','pipe','ignore'],
  }).toString().trim());
  check(Number.isSafeInteger(uid) && uid > 0);
  const device = directory(storage, uid).dev;
  if (!gate || kind === 'installation-completion') check(device === directory(incoming, uid).dev);
  directory(custody, 0);
  const root = custody + '/' + operationId;
  directory(root, 0);
  if (gate) return inspectInstallationGate(operationId, kind, root, uid, held, readerCommand);
  const name = incoming + '/' + operationId + '-' + kind + '.json';
  const raw = read(name, uid, 0o600, 65536);
  const r = json(raw);
  const fields = ['format','kind','operationId','command','action','deploymentId','releaseId','targetCommit',
    'phase','generation','recoveryReference','leaseExpiresAt','heartbeat','journalAnchor','images','containers',
    'databaseOid','systemIdentifier'];
  if (registering) fields.push('actor','workstationId','maintenanceSha256','archiveSha256','inventory',
    'bindingSha256','currentMemberSha256','proposedMemberSha256');
  if (kind === 'registration-prepared') fields.push('preparation','currentBackup');
  if (kind === 'deployment') fields.push('deployment');
  if (kind === 'compose') fields.push('composeAction','direction','checkpointReference','image');
  if (installing) fields.push('installation','closureSha256');
  if (kind === 'initial') fields.push('preparation');
  if (inspecting) fields.push('interruption');
  if (kind === 'pointer-recovery') fields.push('pointerRecovery');
  check(same(Object.keys(r).sort(), fields.sort()) && r.format === 'sabalan-biometric-review/v1' &&
    r.kind === kind && r.operationId === operationId && id(r.deploymentId) && id(r.releaseId) &&
    /^[a-f0-9]{40}$/.test(r.targetCommit) && Number.isSafeInteger(r.generation) &&
    digest(r.heartbeat) && (installing ? digest(r.installation) : [r.journalAnchor, r.recoveryReference].every(digest)) &&
    /^[1-9][0-9]{0,9}$/.test(r.databaseOid) && /^[1-9][0-9]{0,19}$/.test(r.systemIdentifier));
  const policyFile = root + '/' + kind + '.policy.json';
  const original = read(policyFile, 0, 0o400, 16384);
  const policy = json(original);
  const fresh = () => {
    const now = Date.now();
    check([policy.validFrom, policy.validUntil, r.leaseExpiresAt].every(Number.isSafeInteger) &&
      policy.validFrom <= now && now < policy.validUntil && policy.validUntil <= r.leaseExpiresAt &&
      r.leaseExpiresAt > now + 30000);
  };
  fresh();
  check(policy.format === 'sabalan-biometric-review-policy/v1' && policy.target === 'production' &&
    policy.operationId === operationId && policy.kind === kind && policy.requestSha256 === sha(raw));
  if (kind === 'compose') {
    const {command, action, composeAction, direction, phase, heartbeat, image, checkpointReference} = r;
    check(same(policy.compose, {command, action, composeAction, direction, phase, heartbeat, image, checkpointReference}));
  }
  function pinned(key, suffix, limit) {
    const bytes = read(root + '/' + kind + '.' + suffix, 0, 0o400, limit);
    check(digest(policy[key]) && sha(bytes) === policy[key]);
    return bytes;
  }
  const source = json(pinned('sourceSha256', 'source.json', 65536));
  checkSource(r, source);
  const rows = journal(pinned('deploymentJournalSha256', 'deployment.jsonl', 16 * 1024 ** 2));
  const restore = json(pinned('restoreSha256', 'restore.json', 16384));
  const registry = kind === 'installation' ? [] : journal(pinned('registryJournalSha256', 'registry.jsonl', 16 * 1024 ** 2));
  const refs = new Set();
  let worker;
  let initial;
  if (registering) {
    const archive = journal(pinned('archiveSha256','archive.jsonl',16 * 1024 ** 2));
    worker = registrationFacts({r, rows, registry, policy, source, restore, archive, uid, policySha256:sha(original)});
    refs.add(r.recoveryReference);
    if (kind === 'registration-prepared') {
      refs.add(r.currentBackup);
      refs.add(r.preparation.reference);
    }
  } else if (installing) {
    installationBoundary(r, rows, policy, source, restore);
    if (inspecting) {
      interruptionBoundary(r, registry, rows, restore, policy, source, uid);
      refs.add(r.interruption.preparation.reference);
      if (kind === 'interruption') {
        const receipts = rows.filter(row => row.event === 'biometric-installation-completed');
        check(receipts.length <= 1);
        if (receipts.length) {
          worker = interruptedWorker(r, rows, policy, source, restore, uid, receipts[0]);
          worker.policySha256 = sha(original);
        } else check(!Object.hasOwn(policy, 'completionOperationId') && !Object.hasOwn(policy, 'workerReference'));
      }
    } else if (kind === 'installation') {
      check(policy.registryJournalSha256 === null && !fs.lstatSync(root + '/installation.registry.jsonl', {throwIfNoEntry: false}));
    } else {
      const {preparation, ...common} = r;
      const prior = read(incoming + '/' + operationId + '-installation.json', uid, 0o600, 65536);
      check(same(json(prior), {...common, kind: 'installation'}) && sha(prior) === policy.installationRequestSha256);
      initialJournal(r, registry, restore);
      refs.add(preparation.reference);
    }
  } else {
    if (r.command === 'verify-enrollment') {
      const {deploymentId, releaseId, targetCommit, phase, generation, recoveryReference} = r;
      const tail = rows.at(-1);
      check(['carrier','deployment'].includes(kind) && phase === 'GATES_PASSED' &&
        r.action === 'checkpoint' && generation === 1 && rows[0].deploymentId === deploymentId &&
        tail.event === 'lease-heartbeat' && tail.phase === phase && tail.hash === r.heartbeat &&
        Date.parse(tail.details.leaseExpiresAt) === r.leaseExpiresAt && registry[3]?.hash === r.journalAnchor);
      initial = {generation, recoveryReference};
      const {inventory} = generationOneBoundary({rows, registry:registry.slice(0,4), current:initial});
      verifyEnrollmentFleet({inventory, r, source});
      if (kind === 'deployment') {
        const {checkpointReference} = r.deployment;
        check(digest(checkpointReference) && checkpointReference !== recoveryReference &&
          same(r.deployment, {deploymentId, releaseId, targetCommit, phase, checkpointReference, generation, recoveryReference}));
      }
    } else initial = checkBoundary(r, rows);
    checkRegistry(r, registry);
    refs.add(r.recoveryReference);
  }
  const checkpoint = kind === 'compose' ? r.checkpointReference : r.deployment?.checkpointReference;
  if (checkpoint) {
    refs.add(initial.recoveryReference);
    refs.add(checkpoint);
  }
  check(restore.format === 'sabalan-biometric-restore-readiness/v1' && restore.operationId === operationId &&
    restore.requestSha256 === policy.requestSha256 && same(Object.keys(restore.members).sort(), [...refs].sort()));
  for (const ref of refs) {
    const bytes = read(incoming + '/' + ref + '.sabrec', uid, 0o600, 600000);
    const member = restore.members[ref];
    const stored = registry.filter(row => row.event === 'stored' && row.details.reference === ref);
    check(stored.length === 1);
    const {reference, ...details} = stored[0].details;
    check(reference === ref && !Object.hasOwn(details, 'deploymentId') &&
      member.bindingSha256 === sha(JSON.stringify({deploymentId: stored[0].deploymentId, ...details})));
    if (ref === checkpoint) {
      check(stored[0].deploymentId === r.deploymentId && details.releaseId === r.releaseId &&
        details.action === 'checkpoint' && details.phase === 'current' && details.previous === initial.recoveryReference);
    }
    check(sha(bytes) === ref && member.size === bytes.length && member.recipient === 'remote-recovery' &&
      digest(member.registryMemberSha256));
    checkEnvelope(bytes);
  }
  if (checkpoint) check(restore.members[initial.recoveryReference].registryMemberSha256 ===
    restore.members[checkpoint].registryMemberSha256);
  if (kind === 'deployment') {
    const carrier = json(read(incoming + '/' + operationId + '-carrier.json', uid, 0o600, 65536));
    const {deployment, ...common} = r;
    check(same(carrier, {...common, kind: 'carrier'}) && digest(policy.carrierRequestSha256) &&
      policy.carrierRequestSha256 === sha(JSON.stringify(carrier) + '\n'));
  }
  check(!fs.lstatSync(incoming + '/' + operationId + '-' + kind + '.signed', {throwIfNoEntry: false}));
  check(read(policyFile, 0, 0o400, 16384).equals(original) && read(name, uid, 0o600, 65536).equals(raw));
  check(same(storageLock(), held));
  fresh();
  if (readerCommand === 'initialize') {
    const {format,operationId:id,kind:selector,...binding} = r;
    const initial = kind === 'initial';
    check((kind === 'installation' || initial) && r.command === readerCommand && policy.command === 'installation-initialize' &&
      policy.gateOperationId !== operationId && digest(policy.gateOperationId) &&
      digest(policy.workerDefinitionSha256) && source.operationId === operationId &&
      same(r.containers,source.fleet.map(item=>item.container).sort()) &&
      same(r.images,[...new Set(source.fleet.map(item=>item.image))].sort()));
    const inputs = installationReviewInputs(operationId,policy.command,kind);
    const verifier = admissionHistoryVerifier();
    const history = {...r,approvalSha256:policy.approvalSha256,maintenanceSha256:policy.maintenanceSha256,
      rollbackReleaseSetSha256:policy.rollbackReleaseSetSha256};
    check(inputs.initialization.gateOperationId === policy.gateOperationId &&
      policy.gateDecisionSha256 === inputs.gateDecisionSha256 && policy.validUntil <= inputs.gateUntil &&
      inputs.initialization.stagedOperationId === policy.stagedOperationId &&
      inputs.initialization.stagedFleetSha256 === policy.stagedFleetSha256 &&
      priorStagedFleet(history,rows,policy,source,uid,read,verifier) === source.workerReference);
    verifier.current();
    inputs.current();
    const proof = {format:'sabalan-biometric-carriers/v1',operationId,target:'production',releaseId:r.releaseId,
      recoveryReference:null,images:r.images,installation:r.installation,closureSha256:r.closureSha256,
      recoveryReadySha256:policy.recoveryReadySha256,initialMemberSha256:restore.initialMemberSha256,
      encryptedBackup:initial?r.preparation.reference:restore.legacy.legacyCheckpoint,
      independentReadback:initial?policy.sourceSha256:restore.legacy.independentReadback,
      restore:policy.restoreSha256,independentAdmission:policy.approvalSha256,
      validFrom:policy.validFrom,expiresAt:policy.validUntil,...(initial?{preparation:r.preparation}:{})};
    return Object.freeze({operationId,kind,requestSha256:policy.requestSha256,sourceSha256:policy.sourceSha256,
      policySha256:sha(original),expiresAt:policy.validUntil,binding,proof});
  }
  return worker;
}

export function validateIndependentBiometricRequest(operationId, kind) {
  try {
    // A structural envelope check alone cannot complete a new Worker review.
    const held = kind === 'interruption' ? storageLock() : null;
    const facts = inspect(operationId, kind);
    check(facts?.binding.command !== 'installation-stage');
    if (kind === 'interruption' && facts) {
      check(facts.kind === kind && same(storageLock(), held));
      compareWorkerBytes(facts, held, () => inspect(operationId, kind));
    }
  }
  catch { throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN'); }
}

// Independent host only. The synchronous consumer may prepare an unsigned
// proposal in memory. It must not publish, sign or release the storage lock.
// Re-read the same custody files before allowing the owner to proceed.
export function withIndependentPc03(operationId, kind, consume) {
  check(kind === 'registration' || kind === 'registration-prepared');
  const held = storageLock();
  const readFresh = () => {
    const proposal = inspect(operationId, kind);
    check(same(held, storageLock()) && proposal.kind === kind && proposal.expiresAt > Date.now() + 30000);
    return proposal;
  };
  const proposal = readFresh();
  check(consume(proposal) === undefined && same(readFresh(), proposal));
}

export function withIndependentBiometricPreflight(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-preflight', consume);
}

// The independent owner installs these modules together under a private
// root-owned directory. Only the isolated recovery image opens the RSA
// key for decryption. Keep the original open storage lock across exec.
function decryptWorker(frame,registry=false) {
  const scripts = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '');
  directory(scripts, 0);
  const program = 'import sys; sys.path.insert(0,sys.argv[1]); from erp_worker_custody import ' +
    (registry ? '_measure_registry; _measure_registry()' : '_read_worker; _read_worker()');
  try {
    return execFileSync('/usr/bin/python3', ['-IB', '-c', program, scripts], {
      cwd: '/', env: {PATH:'/usr/bin:/bin', LC_ALL:'C'}, input: frame, maxBuffer: 529096,
      stdio: ['pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore','ignore',9],
    });
  } catch (error) {
    if (Buffer.isBuffer(error.stdout)) error.stdout.fill(0);
    throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN');
  }
}

function compareWorkerBytes(facts, held, readFresh) {
  let plaintext, input;
  try {
    const {inventory, ciphertext} = facts;
    const {workerDefinitionSha256} = facts.readerRecovery;
    check(digest(workerDefinitionSha256) && digest(facts.binding.workerReference) && same(storageLock(), held));
    input = Buffer.concat([Buffer.from(facts.binding.workerReference + workerDefinitionSha256, 'ascii'), ciphertext]);
    plaintext = decryptWorker(input);
    check(same(storageLock(), held) && same(readFresh(), facts));
    verifyIndependentWorkerMember(plaintext, inventory, facts);
  } finally {
    if (Buffer.isBuffer(plaintext)) plaintext.fill(0);
    input?.fill(0);
  }
  check(same(storageLock(), held) && same(readFresh(), facts));
}

export function withIndependentWorkerStage(operationId, consume) {
  return workerReview(operationId, 'installation-gate', consume);
}

export function withIndependentStagedReaders(operationId, consume) {
  return workerReview(operationId, 'installation-staged', consume);
}

async function workerReview(operationId, kind, consume) {
  try {
    check(typeof consume === 'function');
    const held = storageLock();
    const readFresh = () => {
      const facts = inspect(operationId, kind);
      check(facts?.binding.command === 'installation-stage' && facts.expiresAt > Date.now() + 30000 &&
        same(storageLock(), held));
      return facts;
    };
    const facts = readFresh();
    const {inventory, ciphertext, ...proposal} = facts;
    compareWorkerBytes(facts, held, readFresh);
    check(consume(Object.freeze(structuredClone(proposal))) === undefined);
    check(same(readFresh(), facts));
  } catch {
    throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN');
  }
}

export function withIndependentReaderInventory(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-inventory', consume);
}

export function withIndependentReaderDrainCheck(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-drain-check', consume);
}

export function withIndependentReaderDrain(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-drain', consume);
}

export function withIndependentDrainedReaders(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-drained', consume);
}

export function withIndependentPreparation(operationId, consume) {
  return withInstallationFacts(operationId, 'installation-prepare', consume);
}

export function withIndependentReaderRecovery(operationId,kind,consume) {
  check(['installation-gate','reader-recovery-step'].includes(kind));
  return withInstallationFacts(operationId,'installation-drain-recover',consume,kind);
}

function withInstallationFacts(operationId, command, consume, kind='installation-gate') {
  try {
    check(typeof consume === 'function');
    const held = storageLock();
    const readFresh = () => {
      const reader = ['installation-inventory', 'installation-drain-check', 'installation-drain', 'installation-drained'].includes(command);
      const facts = inspect(operationId, kind, reader || command === 'installation-drain-recover' ? command : undefined);
      check(facts?.binding.command === command && facts.expiresAt > Date.now() + 30000 &&
        same(storageLock(), held));
      return facts;
    };
    const facts = readFresh();
    check(consume(facts) === undefined);
    check(same(readFresh(), facts));
  } catch {
    throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN');
  }
}

// Capture only the fixed backup-side inputs. The transfer request supplies
// correlation and a deadline ceiling. It never selects authority or scope.
export function installationReviewInputs(operationId, command, kind) {
  const early = kind === 'early-return' && command === 'early-rollback-carriers';
  const returning = early || kind === 'enrolled-return' && command === 'enrolled-rollback-carriers';
  const initializing = command === 'installation-initialize';
  const inner = kind === 'installation' || kind === 'initial';
  const restoringReaders = command === 'installation-drain-recover';
  check(digest(operationId) && (returning || kind === 'installation-gate' ||
    (restoringReaders && kind === 'reader-recovery-step') ||
    (initializing && (inner || kind === 'installation-completion')) ||
    (kind === 'installation-staged' && command === 'installation-stage')));
  const held = storageLock();
  const keys = '/etc/sabalan/biometric-admission';
  directory(keys, 0);
  directory(custody, 0);
  const uid = Number(execFileSync('/usr/bin/id', ['-u', 'sabalan-backup'], {
    env:{PATH:'/usr/bin:/bin', LC_ALL:'C'}, timeout:2000, stdio:['ignore','pipe','ignore']
  }).toString().trim());
  check(Number.isSafeInteger(uid) && uid > 0);
  directory(storage, uid);
  const captured = [];
  function capture(...args) {
    const bytes = read(...args);
    captured.push({args,bytes});
    return bytes;
  }
  const mandate = json(capture(keys+'/installation.json',0,0o400,16384));
  if (initializing) check(directory(incoming,uid).dev === directory(storage,uid).dev);
  const raw = capture((inner ? incoming : storage)+'/'+operationId+'-'+kind+'.json',uid,0o600,65536);
  const request = json(raw);
  check(request.command === (inner?'initialize':command) && request.operationId === operationId && request.kind === kind);
  const root = custody+'/'+operationId;
  let gateDecisionSha256, gateUntil;
  if (kind === 'installation-staged') {
    directory(root,0);
    gateUntil = json(capture(root+'/installation-gate.policy.json',0,0o400,16384)).validUntil;
    gateDecisionSha256 = sha(capture(storage+'/'+operationId+'-installation-gate.signed',uid,0o600,65536));
  }
  let recovery, drain, drainDecisionSha256, stage, initialization;
  let readerCustodySha256;
  if (mandate.commands?.includes('early-rollback-carriers')) {
    recovery = json(capture(keys+'/recovery.json',0,0o400,16384));
    const e = recovery.readerRecovery;
    check(recovery.format === 'sabalan-biometric-installation-recovery/v1' && recovery.legacy === null &&
      recovery.approvalSha256 === mandate.approvalSha256 && recovery.maintenanceSha256 === mandate.maintenanceSha256 &&
      e.format === 'sabalan-biometric-reader-recovery/v1' && e.inventorySha256 === null && e.workerDefinitionSha256 === null &&
      ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackInventory','rollbackReleaseSetSha256']
        .every(k=>e[k] === mandate[k]) && e.executorSha256 === mandate.manifest.earlyRecovery &&
      [e.readbackSha256,e.restoreSha256,e.rollbackInventory,recovery.initialMemberSha256].every(digest) &&
      e.readbackSha256 !== e.restoreSha256 && e.carriers.length === 2 &&
      e.carriers.every(c=>c.status === 'running' && c.health === 'healthy' && c.registry === 'absent') &&
      mandate.earlyAuthorization.approved === true && mandate.returnAuthorization.approved === true &&
      ['installation-preflight','installation-inventory','installation-drain-check','installation-drain',
        'installation-drained','installation-prepare','installation-stage','installation-initialize',
        'enrolled-rollback-carriers'].every(item=>mandate.commands.includes(item)));
    const preview = capture(custody+'/preview-'+mandate.deploymentId+'.sabrec',0,0o400,600000);
    checkEnvelope(preview);
    readerCustodySha256 = sha(JSON.stringify(recovery));
  }
  if (!['installation-preflight','installation-inventory'].includes(command)) {
    recovery ??= json(capture(keys+'/recovery.json',0,0o400,16384));
    if (command !== 'installation-drain-check' && recovery.readerRecovery.inventorySha256 === null) {
      const readerRecovery = archivedReaderRecovery(recovery.readerRecovery,fs.readdirSync(storage),
        name=>capture(storage+'/'+name,uid,0o600,65536),admissionHistoryVerifier());
      recovery = {...recovery,readerRecovery};
    }
    if ((command === 'installation-stage' || returning || initializing) && recovery.legacy === null) {
      const inventory = recovery.readerRecovery.inventorySha256;
      check(digest(inventory));
      const prepared = json(capture(custody+'/prepare-'+inventory+'.json',0,0o400,4096));
      check(digest(prepared.operationId) && digest(prepared.decisionSha256));
      const prefix = storage+'/'+prepared.operationId+'-installation-gate';
      const signed = capture(prefix+'.signed',uid,0o600,65536);
      const raw = capture(prefix+'.json',uid,0o600,65536);
      const decision = admissionHistoryVerifier().verify(json(signed));
      const p = decision.proof;
      check(sha(signed) === prepared.decisionSha256 && decision.approved === true &&
        decision.requestSha256 === sha(raw) && decision.kind === 'installation-gate' &&
        p.operationId === prepared.operationId && p.target === 'production' &&
        p.binding.command === 'installation-prepare' && p.binding.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
        same(json(raw),{format:'sabalan-biometric-review/v1',kind:decision.kind,operationId:p.operationId,...p.binding}) &&
        ['deploymentId','releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256',
          'databaseOid','systemIdentifier'].every(k=>p.binding[k] === mandate[k]) &&
        p.independentAdmission === mandate.approvalSha256 && same(p.manifest,mandate.manifest) &&
        p.inventorySha256 === inventory && same(p.readerRecovery,recovery.readerRecovery) &&
        p.rollbackInventory === mandate.rollbackInventory && p.initialMemberSha256 === recovery.initialMemberSha256 &&
        digest(p.legacyCheckpoint) && digest(p.independentReadback) && p.independentReadback !== p.legacyCheckpoint);
      const {legacyCheckpoint,independentReadback,rollbackInventory} = p;
      recovery = {...recovery,legacy:{legacyCheckpoint,independentReadback,rollbackInventory}};
    }
    if (returning || initializing) {
      const inventory = recovery.readerRecovery.inventorySha256;
      check(digest(inventory));
      stage = json(capture(custody+(early?'/before-':'/stage-')+inventory+'.json',0,0o400,4096));
      check(digest(stage.stageOperationId) && digest(stage.stageDecisionSha256));
      if (initializing) {
        const signed = capture(storage+'/'+stage.stageOperationId+'-installation-staged.signed',uid,0o600,65536);
        check(sha(signed) === stage.stageDecisionSha256);
        const p = admissionHistoryVerifier().verify(json(signed)).proof;
        check(p.operationId === stage.stageOperationId && p.inventorySha256 === inventory && digest(p.stagedFleetSha256) &&
          same(p.readerRecovery,recovery.readerRecovery) && p.independentAdmission === mandate.approvalSha256 &&
          p.initialMemberSha256 === recovery.initialMemberSha256 && same(p.manifest,mandate.manifest));
        initialization = {stagedOperationId:p.operationId,stagedFleetSha256:p.stagedFleetSha256};
        if (kind !== 'installation-gate') {
          const anchor = json(capture(custody+'/initialize-'+inventory+'.json',0,0o400,4096));
          const id = anchor.operationId;
          check(digest(id) && (inner ? id !== operationId : id === operationId));
          const bytes = capture(storage+'/'+id+'-installation-gate.signed',uid,0o600,65536);
          const gate = admissionHistoryVerifier().verify(json(bytes)).proof;
          gateDecisionSha256 = sha(bytes);
          check(gateDecisionSha256 === anchor.decisionSha256 && gate.operationId === id &&
            gate.binding.command === command && gate.stagedOperationId === p.operationId &&
            gate.stagedFleetSha256 === p.stagedFleetSha256 && gate.independentAdmission === mandate.approvalSha256 &&
            gate.inventorySha256 === inventory && gate.recoveryReadySha256 === p.recoveryReadySha256 &&
            gate.binding.heartbeat === request.heartbeat && gate.binding.installation === request.installation &&
            gate.binding.closureSha256 === request.closureSha256 &&
            ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier','phase'].every(k=>gate.binding[k] === request[k]));
          gateUntil = gate.expiresAt;
          initialization.gateOperationId = id;
          if (kind === 'initial' || kind === 'installation-completion') directory(root,0);
        }
      }
    }
    if (command === 'installation-drained' || restoringReaders) {
      const {inventorySha256} = recovery.readerRecovery;
      check(digest(inventorySha256));
      drain = json(capture(custody+'/drain-'+inventorySha256+'.json',0,0o400,65536));
      const prior = drain.drainOperationId;
      check(digest(prior));
      const envelope = json(capture(storage+'/'+prior+'-installation-gate.signed',uid,0o600,65536));
      const decision = admissionHistoryVerifier().verify(envelope);
      check(decision.approved === true && decision.proof.operationId === prior &&
        decision.proof.inventorySha256 === inventorySha256 &&
        decision.proof.drainIntentSha256 === sha(JSON.stringify(drain.intent)+'\n'));
      drainDecisionSha256 = sha(JSON.stringify(decision));
    }
  }
  let gate;
  const history = [];
  if (restoringReaders) {
    const total = recoveryIndex(request);
    const inventory = recovery.readerRecovery.inventorySha256;
    const ledger = '/srv/sabalanerp-recovery/biometric-issuer';
    check(directory(ledger,0).dev === directory(storage,uid).dev && digest(inventory));
    const verifier = admissionHistoryVerifier();
    for (let n=0;n<total;n++) {
      // Each reservation is created once, before the corresponding publication.
      // An incomplete attempt leaves no usable predecessor and cannot be retried.
      const pointer = json(capture(ledger+'/reader-'+inventory+'-'+n+'.json',0,0o400,4096));
      const {operationId:id,policySha256} = pointer;
      check(digest(id) && digest(policySha256) && id !== operationId);
      const priorKind = n ? 'reader-recovery-step' : 'installation-gate';
      const bytes = capture(custody+'/'+id+'/'+priorKind+'.policy.json',0,0o400,16384);
      check(sha(bytes)===policySha256);
      const p = json(bytes);
      const envelope = json(capture(storage+'/'+id+'-'+priorKind+'.signed',uid,0o600,65536));
      const signed = verifier.verify(envelope);
      check(p.operationId === id && signed.approved === true && signed.kind === priorKind &&
        signed.proof.operationId === id && signed.proof.policySha256 === policySha256 &&
        signed.proof.binding.command === command && p.heartbeat === request.heartbeat &&
        signed.proof.independentAdmission === mandate.approvalSha256 &&
        signed.proof.expiresAt === p.validUntil && p.inventorySha256 === inventory);
      if (!n) gate=p;
      gateUntil = Math.min(gateUntil ?? p.validUntil,p.validUntil);
      history.push({operationId:id,policySha256,decisionSha256:sha(JSON.stringify(signed))});
    }
    verifier.current();
  }
  function current() {
    check(same(storageLock(),held));
    directory(keys,0);
    directory(custody,0);
    directory(storage,uid);
    if (initializing) check(directory(incoming,uid).dev === directory(storage,uid).dev);
    for (const {args,bytes} of captured) check(read(...args).equals(bytes));
  }
  function measure(source) {
    check(initializing && same(storageLock(),held) && source.operationId === operationId);
    const completing = kind === 'installation-completion';
    const writer = completing ? source.preparation.operationId : operationId;
    const sealed = completing || kind === 'initial';
    check(digest(writer) && (completing ? writer !== operationId : true));
    const names = kind === 'installation-gate' ? [] : [writer+'-installation.json'];
    if (sealed) {
      check(digest(source.preparation.reference));
      names.push(writer+'-initial.json',source.preparation.reference+'.sabrec');
    }
    if (completing) names.push(writer+'-evidence.json');
    check(same(Object.keys(source.localFiles).sort(),names.sort()));
    const expected = [...names];
    if (sealed) expected.push(writer+'-installation.signed');
    if (completing) expected.push(writer+'-initial.signed');
    check(same(fs.readdirSync(incoming).sort(),expected.sort()));
    const files = new Map();
    for (const name of names) {
      const bytes = capture(incoming+'/'+name,uid,0o600,name.endsWith('.sabrec')?600000:65536);
      check(sha(bytes) === source.localFiles[name]);
      files.set(name,bytes);
    }
    if (!sealed) return {};
    const reference = source.preparation.reference;
    const ciphertext = files.get(reference+'.sabrec');
    const registryMemberSha256 = recovery.initialMemberSha256;
    check(sha(ciphertext) === reference && digest(registryMemberSha256));
    checkEnvelope(ciphertext);
    const registry = journal(Buffer.from(source.registryJournal));
    const {reference:stored,...details} = registry[1].details;
    const bindingSha256 = sha(JSON.stringify({deploymentId:mandate.deploymentId,...details}));
    check(stored === reference && details.operationId === writer && details.action === 'initialize' &&
      details.releaseId === mandate.releaseId && details.phase === 'initial' && details.previous === null &&
      registry.length === (completing?4:3) && source.preparation.journalAnchor === registry[2].hash);
    const installation = json(files.get(writer+'-installation.json'));
    const initial = json(files.get(writer+'-initial.json'));
    check(same(initial,{...installation,kind:'initial',preparation:source.preparation}) &&
      initial.heartbeat === request.heartbeat && initial.installation === request.installation &&
      initial.closureSha256 === request.closureSha256 && initial.operationId === writer);
    const verifier = admissionHistoryVerifier();
    for (const review of completing ? ['installation','initial'] : ['installation']) {
      const envelope = capture(incoming+'/'+writer+'-'+review+'.signed',uid,0o600,65536);
      const signed = verifier.verify(json(envelope));
      const proof = signed.proof;
      check(signed.kind === review && signed.approved === true && proof.operationId === writer &&
        signed.requestSha256 === source.localFiles[writer+'-'+review+'.json'] &&
        proof.initialMemberSha256 === registryMemberSha256 && proof.installation === request.installation &&
        proof.independentAdmission === mandate.approvalSha256 && proof.recoveryReadySha256 === source.recoveryReadySha256 &&
        proof.closureSha256 === request.closureSha256 && proof.expiresAt > Date.now()+30000 &&
        (review === 'installation' ? proof.encryptedBackup === recovery.legacy.legacyCheckpoint :
          proof.encryptedBackup === reference && same(proof.preparation,source.preparation)));
    }
    if (completing) check(same(json(files.get(writer+'-evidence.json')),{...installation,kind:'evidence',
      evidence:{installation:request.installation,generation:1,recoveryReference:reference,journalAnchor:source.journalAnchor}}));
    const frame = Buffer.concat([Buffer.from(reference+registryMemberSha256,'ascii'),ciphertext]);
    try {
      current();
      const measurement = decryptWorker(frame,true);
      check(measurement.equals(Buffer.from(bindingSha256+registryMemberSha256,'ascii')));
      current();
      verifier.current();
    } finally { frame.fill(0); }
    return {[reference]:{registryMemberSha256,bindingSha256,size:ciphertext.length,recipient:'remote-recovery'}};
  }
  return {mandate, recovery, readerCustodySha256, stage, initialization, measure, root, requestSha256:sha(raw),
    ...(restoringReaders ? {history,gate,request} : {}),
    deadline:returning||inner?request.leaseExpiresAt:request.reviewExpiresAt,
    gateDecisionSha256, gateUntil, drain, drainDecisionSha256, current};
}

export function independentDrainIntent(source, deployment, policy) {
  const inventory = journal(Buffer.from(deployment)).find(row=>row.event === 'biometric-reader-inventory').details.inventory;
  return drainIntent({...source.cut,heartbeat:source.heartbeat},inventory,policy);
}

// Rebuild the three records from the signed original pair and independently
// observed candidate. No operation, image or container can come from an
// acknowledgement alone. This comparison carries no issuance authority.
export function checkReturnPair({source,r,original,initial,receiptHash,stagedFleetSha256,releaseBeat}) {
  const [worker,api] = original;
  const [live,retained] = source.fleet;
  const late = Object.hasOwn(source,'closedPair');
  const stopping = Object.hasOwn(source,'stop');
  if(r.phase==='GATES_PASSED') check((late||stopping) && digest(releaseBeat) && releaseBeat!==r.heartbeat);
  if(stopping) {
    const {step,readers,browsers}=source.stop;
    check(!late && ['RELEASE_STARTED','GATES_PASSED'].includes(r.phase) && live.container!==worker.container &&
      r.stopSha256===sha(JSON.stringify(source.stop)) && ['api','worker'].includes(step) &&
      same(source.stop,{format:'sabalan-candidate-stop/v1',deploymentId:r.deploymentId,targetCommit:r.targetCommit,
        phase:r.phase,step,readers,browsers}) && Array.isArray(readers) && Array.isArray(browsers) &&
      readers.length===2 && browsers.length===2 && new Set([...readers,...browsers].map(row=>row[0])).size===4);
    for(const [i,row] of [...readers,...browsers].entries()) {
      const [cid,startedAt,finishedAt,pid,claim]=row;
      const running=pid>1;
      check(Array.isArray(row) && row.length===(i<2?5:4) && digest(cid) && Number.isSafeInteger(pid) &&
        0<Date.parse(startedAt) && Date.parse(startedAt)<=Date.now() &&
        (running ? (step==='api'||i===0) : pid===0 && Date.parse(startedAt)<Date.parse(finishedAt) &&
          Date.parse(finishedAt)<=Date.now()));
      if(i>=2) {
        if(r.phase==='GATES_PASSED') check(running===(step==='api') &&
          Date.parse(readers[1][1])<=Date.parse(startedAt));
        continue;
      }
      const item=source.fleet[i];
      check(cid===item.container && digest(claim) && running===(step==='api'||i===0) &&
        (!running || finishedAt==='0001-01-01T00:00:00Z') &&
        same(item.state,{status:running?'running':'exited',pid,running,paused:false,restarting:false,dead:false,
          oomKilled:false,exitCode:0,error:'',startedAt,finishedAt}) &&
        (item.ports===null || item.ports && !Array.isArray(item.ports) && typeof item.ports==='object' &&
          Object.values(item.ports).every(value=>value===null)));
    }
    check(readers[0][4]!==readers[1][4] && Date.parse(readers[0][1])<=Date.parse(readers[1][1]));
  } else check(!Object.hasOwn(r,'stopSha256'));
  if (late) {
    check(['RELEASE_STARTED','GATES_PASSED'].includes(r.phase) && live.container!==worker.container &&
      r.closedPairSha256 === sha(JSON.stringify(source.closedPair)) &&
      Array.isArray(source.closedPair) && source.closedPair.length===2);
    for(const [i,item] of source.fleet.entries()) {
      const proof=source.closedPair[i];
      const [cid,startedAt,finishedAt,...digests]=proof;
      check(proof.length===6 && cid===item.container && digests.every(digest) &&
        Date.parse(startedAt)>0 && Date.parse(startedAt)<Date.parse(finishedAt) && Date.parse(finishedAt)<=Date.now() &&
        same(item.state,{status:'exited',pid:0,running:false,paused:false,restarting:false,dead:false,
          oomKilled:false,exitCode:0,error:'',startedAt,finishedAt}));
    }
    check(new Set(source.closedPair.flatMap(row=>row.slice(3))).size===6 &&
      Date.parse(live.state.startedAt)<=Date.parse(retained.state.startedAt) &&
      Date.parse(live.state.finishedAt)>=Date.parse(retained.state.finishedAt));
  } else check(!Object.hasOwn(r,'closedPairSha256'));
  check(original.length === 2 && source.fleet.length === 2 && worker.service === 'backend' &&
    same(stopping?{...api,state:retained.state,ports:retained.ports}:late?{...api,state:retained.state}:api,retained) && same(initial.containers,[worker.container,api.container].sort()) &&
    same(initial.images,[...new Set([worker.image,api.image])].sort()));
  if (worker.container === live.container) {
    check(source.workerChange === null && same(worker,live));
    return;
  }
  const {deploymentId,inventorySha256,workerReference,recoveryReference} = r;
  const heartbeat = r.phase==='GATES_PASSED' ? releaseBeat : r.heartbeat;
  const {configHash,records} = source.workerChange;
  check(['RELEASE_STARTED','GATES_PASSED'].includes(r.phase) && source.controlImage !== worker.image &&
    /^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(deploymentId) &&
    live.container !== api.container && digest(live.container) && digest(configHash) &&
    same(live,{...worker,container:live.container,image:source.controlImage,...(stopping?{state:live.state,ports:live.ports}:late?{state:live.state}:{})}));
  const enrolledId = worker.container;
  const enrolledCutSha256 = sha(JSON.stringify([stagedFleetSha256,receiptHash,recoveryReference]));
  check(same(records,['intent','removed','created'].map((step,i)=>({deploymentId,heartbeat,inventorySha256,
    workerReference,enrolledId,stagedFleetSha256,enrolledCutSha256,image:source.controlImage,configHash,
    step,id:i===2?live.container:enrolledId}))));
}

// A return is a fresh authority over one immutable enrolled cut. The
// transfer account cannot select the original publication or any grant.
function returnHistory(r,rows,registry,source,policy,restore,uid,capture,verifier) {
  const {preparation,current,localFiles} = source;
  const {operationId,reference} = preparation;
  const receipts = rows.filter(row=>row.event === 'biometric-installation-completed');
  check(receipts.length === 1 && receipts[0].sequence < rows.length && digest(operationId) &&
    new Set([operationId,r.operationId,r.stageOperationId]).size === 3 && reference === r.recoveryReference &&
    same(current,{generation:1,recoveryReference:reference}) && source.registry === 'published-empty');
  const [receipt] = receipts;
  const original = rows.slice(0,receipt.sequence);
  const beat = original.at(-2);
  const {deploymentId,releaseId,targetCommit,maintenanceSha256,inventorySha256,journalAnchor} = r;
  const {controlImage,rollbackReleaseSet} = source;
  const session = {deploymentId,releaseId,targetCommit,bootstrap:false,phase:receipt.phase,controlImage,
    rollbackReleaseSet,maintenanceImages:rows[0].details.maintenanceImages};
  enrolledCut({rows:original,session,current,record:preparation,pointer:{pending:null,value:current},journalAnchor});
  const inventory = rows.find(row=>row.event === 'biometric-reader-inventory').details.inventory;
  const cut = rows.find(row=>row.event === 'biometric-installation-prepared');
  const {legacyCheckpoint,rollbackInventory,independentReadback} = cut.details;
  check(same(restore.legacy,{legacyCheckpoint,rollbackInventory,independentReadback}) &&
    inventorySha256 === sha(JSON.stringify(inventory)) && inventorySha256 === policy.inventorySha256 &&
    inventorySha256 === source.inventorySha256 && maintenanceSha256 === inventory.maintenanceSha256 &&
    beat.event === 'lease-heartbeat' && receipt.phase === 'MUTATION_STARTED' &&
    same(rows.filter(row=>row.event.startsWith('biometric-')).map(row=>row.event),[
      'biometric-reader-inventory','biometric-readers-drained','biometric-installation-prepared','biometric-installation-completed']));
  const phases = ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'];
  let phase = 0;
  let previous = Date.parse(receipt.at);
  let expiry = Date.parse(beat.details.leaseExpiresAt);
  for (const row of rows.slice(receipt.sequence)) {
    const at = Date.parse(row.at);
    check(at >= previous && at < expiry);
    if (row.event === 'phase-transition') {
      check(!Object.hasOwn(row,'details') && rows[row.sequence-2].event === 'lease-heartbeat');
      phase++;
    } else {
      check(row.event === 'lease-heartbeat' && same(Object.keys(row.details),['leaseExpiresAt']));
      expiry = Date.parse(row.details.leaseExpiresAt);
      check(at < expiry);
    }
    check(phase < phases.length && row.phase === phases[phase]);
    previous = at;
  }
  check(phases[phase] === r.phase && expiry === r.leaseExpiresAt && rows.at(-1).event === 'lease-heartbeat' &&
    rows.at(-1).hash === r.heartbeat && previous <= Date.now() &&
    rows.every(row=>row.deploymentId === deploymentId) &&
    same(registry.map(row=>row.event),['started','stored','prepared','completed']) &&
    registry.at(-1).hash === journalAnchor && registry[2].hash === preparation.journalAnchor &&
    same(preparation,{generation:1,previous:null,reference,journalAnchor:registry[2].hash,operationId}));
  const actor = registry[0].details.actor;
  check(id(actor) && registry.every((row,i)=>row.deploymentId === deploymentId &&
    row.phase === 'BIOMETRIC_REGISTRY' && Date.parse(row.at) >= Date.parse(i ? registry[i-1].at : beat.at) &&
    Date.parse(row.at) <= Date.parse(receipt.at) &&
    same(row.details,{actor,operationId,releaseId,action:'initialize',previous:null,...(i?{reference}:{}),
      ...(i===1?{phase:'initial'}:{})})));
  const files = [reference+'.sabrec',...['-installation.json','-initial.json','-evidence.json'].map(s=>operationId+s)];
  const names = [...files,operationId+'-installation.signed',operationId+'-initial.signed'].sort();
  check(same(fs.readdirSync(incoming).sort(),names) && same(Object.keys(localFiles).sort(),files.sort()));
  const pair = name=>{
    const bytes = capture(incoming+'/'+name,uid,0o600,name.endsWith('.sabrec')?600000:65536);
    check(sha(bytes) === localFiles[name]);
    return bytes;
  };
  const registryCipher = pair(reference+'.sabrec');
  check(sha(registryCipher) === reference);
  checkEnvelope(registryCipher);
  const init = json(pair(operationId+'-installation.json'));
  const {databaseOid,systemIdentifier} = r;
  const {containers,images} = init;
  const closureSha256 = policy.closureSha256;
  check(same(init,{format:r.format,kind:'installation',operationId,command:'initialize',action:'initialize',
    deploymentId,releaseId,targetCommit,phase:receipt.phase,generation:0,recoveryReference:null,
    leaseExpiresAt:Date.parse(beat.details.leaseExpiresAt),heartbeat:beat.hash,journalAnchor:null,images,
    containers,databaseOid,systemIdentifier,installation:cut.hash,closureSha256}));
  for (const kind of ['installation','initial']) {
    const prefix = operationId+'-'+kind;
    const raw = pair(prefix+'.json');
    const decision = verifier.verify(json(capture(incoming+'/'+prefix+'.signed',uid,0o600,65536)));
    const p = decision.proof;
    check(same(json(raw),{...init,kind,...(kind==='initial'?{preparation}:{})}) &&
      decision.format === 'sabalan-biometric-independent/v1' && decision.kind === kind && decision.approved === true &&
      decision.requestSha256 === sha(raw) && p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
      p.operationId === operationId && p.releaseId === releaseId && p.recoveryReference === null &&
      p.installation === cut.hash && p.closureSha256 === closureSha256 && p.recoveryReadySha256 === policy.recoveryReadySha256 &&
      p.initialMemberSha256 === restore.initialMemberSha256 && same(p.images,images) &&
      Number.isSafeInteger(p.expiresAt) && p.expiresAt > Date.parse(registry[2].at) && p.expiresAt <= init.leaseExpiresAt &&
      [p.independentAdmission,p.restore,p.independentReadback].every(digest) &&
      (kind === 'initial' ? p.encryptedBackup === reference && same(p.preparation,preparation) :
        p.encryptedBackup === legacyCheckpoint && p.independentReadback === independentReadback));
  }
  check(same(json(pair(operationId+'-evidence.json')),{...init,kind:'evidence',evidence:{
    installation:cut.hash,generation:1,recoveryReference:reference,journalAnchor}}));
  const prefix = storage+'/'+r.stageOperationId+'-installation-staged';
  const signed = capture(prefix+'.signed',uid,0o600,65536);
  check(sha(signed) === policy.stageDecisionSha256 && r.stageDecisionSha256 === policy.stageDecisionSha256 &&
    r.stageOperationId === policy.stageOperationId);
  const staged = verifier.verify(json(signed)).proof;
  check(digest(staged.stagedFleetSha256) && staged.binding.workerReference === r.workerReference &&
    same(staged.readerRecovery,restore.readerRecovery) && staged.initialMemberSha256 === restore.initialMemberSha256);
  const historyPolicy = {...policy,stagedOperationId:policy.stageOperationId,stagedFleetSha256:staged.stagedFleetSha256};
  const historyRequest = {...init,maintenanceSha256,approvalSha256:policy.approvalSha256,
    rollbackReleaseSetSha256:inventory.rollbackReleaseSetSha256};
  let releaseBeat;
  if(r.phase==='GATES_PASSED') {
    check(rows.at(-2).event==='phase-transition' && rows.at(-2).phase===r.phase &&
      rows.at(-3).event==='lease-heartbeat' && rows.at(-3).phase==='RELEASE_STARTED');
    releaseBeat=rows.at(-3).hash;
  }
  const worker = priorStagedFleet(historyRequest,original.slice(0,-1),historyPolicy,source,uid,capture,verifier,
    {r,initial:init,receiptHash:receipt.hash,releaseBeat});
  check(worker === r.workerReference && same(fs.readdirSync(incoming).sort(),names));
  checkClosedReaders(historyRequest,rows,policy,source,restore);
  return {inventory,completionHash:receipt.hash};
}

function earlyHistory(r,rows,source,policy,restore,uid,capture,verifier) {
  const {stageOperationId:id,stageDecisionSha256,leaseExpiresAt,heartbeat} = r;
  const {inventory} = rows.find(row=>row.event==='biometric-reader-inventory').details;
  const prefix = storage+'/'+id+'-installation-gate';
  const raw = capture(prefix+'.json',uid,0o600,65536);
  const bytes = capture(prefix+'.signed',uid,0o600,65536);
  const decision = verifier.verify(json(bytes));
  const p = decision.proof;
  const {format,operationId,kind,...binding} = json(raw);
  const prepared = rows.filter(row=>row.event === 'biometric-installation-prepared');
  const i = rows.findIndex(row=>row.hash === binding.heartbeat);
  const now = rows.at(-1);
  check(digest(id) && digest(stageDecisionSha256) && sha(bytes) === stageDecisionSha256 &&
    decision.format === 'sabalan-biometric-independent/v1' && decision.kind === 'installation-gate' &&
    decision.approved === true && decision.requestSha256 === sha(raw) &&
    p.operationId === id && p.target === 'production' && p.format === 'sabalan-biometric-installation-gate/v1' &&
    format === 'sabalan-biometric-review/v1' && operationId === id && kind === decision.kind &&
    same(p.binding,binding) && binding.command === 'installation-stage' &&
    p.independentAdmission === policy.approvalSha256 && same(p.manifest,policy.manifest) &&
    p.recoveryHandoff === policy.recoveryHandoff && same(p.readerRecovery,restore.readerRecovery) &&
    p.inventorySha256 === r.inventorySha256 && p.initialMemberSha256 === source.initialMemberSha256 &&
    ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier','maintenanceSha256',
      'phase','workerReference'].every(key=>binding[key] === r[key]) &&
    binding.closureSha256 === policy.closureSha256 && binding.rollbackReleaseSetSha256 === policy.rollbackReleaseSetSha256 &&
    prepared.length === 1 && prepared[0].hash === binding.installation && prepared[0].phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    ['legacyCheckpoint','independentReadback','rollbackInventory'].every(key=>
      p[key] === restore.legacy[key] && p[key] === prepared[0].details[key]) &&
    i >= prepared[0].sequence && i < rows.length-1 &&
    rows.slice(i).every(row=>row.event === 'lease-heartbeat' && row.phase === 'MUTATION_STARTED') &&
    rows.every(row=>row.deploymentId === r.deploymentId &&
      !['biometric-installation-completed','protected-configuration-verified'].includes(row.event) &&
      !/^biometric-(legacy-|enrolled-)/.test(row.event)) &&
    same(rows.filter(row=>row.event==='phase-transition').slice(-5).map(row=>row.phase),
      ['TRAFFIC_BLOCKED','SERVICES_DRAINED','LOCAL_CHECKPOINT_VERIFIED','REMOTE_CHECKPOINT_VERIFIED','MUTATION_STARTED']) &&
    now.hash === heartbeat && Date.parse(now.details.leaseExpiresAt) === leaseExpiresAt &&
    source.heartbeat === heartbeat && source.registry === 'empty' && source.priorEnrollment === 'absent' &&
    source.generation === 0 && source.journalAnchor === null && source.recoveryReference === null &&
    source.holder === 'sabalan-lock-'+r.deploymentId && source.advisoryId === 741936425 &&
    Number.isSafeInteger(source.pid) && source.pid > 0 && /^\d+\.\d{6}$/.test(source.birth));
  checkClosedReaders({...r,closureSha256:policy.closureSha256},rows,policy,source,restore);
  checkEarlyFacts(r,inventory);
  return {inventory};
}

export function checkEarlyFacts(r,inventory) {
  const slots = new Map(inventory.carriers.map(old=>[old.service,old]));
  const ids = new Set(inventory.carriers.map(old=>old.id));
  check(slots.size === 2 && ids.size === 2 && inventory.carriers.length === 2 &&
    same(r.images,[...new Set(inventory.carriers.map(old=>old.image))].sort()) &&
    [1,2].includes(r.facts.length));
  let last = '', created = 0;
  for (const fact of r.facts) {
    const [service,id,changed,finished] = fact;
    const old = slots.get(service);
    check(fact.length === 4 && slots.delete(service) && digest(id) && id > last &&
      changed === (id !== old.id) && typeof finished === 'string');
    if (changed) {
      check(!ids.has(id) && finished === '0001-01-01T00:00:00Z');
      created++;
    } else check(Date.parse(finished)>0);
    last = id;
  }
  check(slots.size || created);
}

function inspectReturn(operationId,held,kind) {
  check(['early-return','enrolled-return'].includes(kind));
  const early = kind === 'early-return';
  const command = early ? 'early-rollback-carriers' : 'enrolled-rollback-carriers';
  const inputs = installationReviewInputs(operationId,command,kind);
  const {root,mandate:m,stage} = inputs;
  const uid = fs.lstatSync(storage).uid;
  check(directory(incoming,uid).dev === directory(storage,uid).dev && uid > 0);
  directory(root,0);
  const captured = [];
  function capture(...args) {
    const bytes = read(...args);
    captured.push({args,bytes});
    return bytes;
  }
  const prefix = storage+'/'+operationId+'-'+kind;
  const request = capture(prefix+'.json',uid,0o600,65536);
  const {format,kind:selector,operationId:id,...binding} = json(request);
  const r = {format,kind,operationId,...binding};
  const raw = capture(root+'/'+kind+'.policy.json',0,0o400,16384);
  const policy = json(raw);
  const pin = (suffix,key,limit=65536)=>{
    const bytes = capture(root+'/'+kind+'.'+suffix,0,0o400,limit);
    check(sha(bytes) === policy[key]);
    return bytes;
  };
  const source = json(pin('source.json','sourceSha256'));
  const rows = journal(pin('deployment.jsonl','deploymentJournalSha256',16*1024**2));
  const registry = early ? null : pin('registry.jsonl','registryJournalSha256');
  const restore = json(pin('restore.json','restoreSha256',16384));
  const auth = early ? m.earlyAuthorization : m.returnAuthorization;
  const {validFrom,validUntil:expiresAt,sourceSha256,requestSha256} = policy;
  check(selector === kind && id === operationId && format === 'sabalan-biometric-review/v1' &&
    sha(request) === inputs.requestSha256 && requestSha256 === inputs.requestSha256 &&
    m.approved === true && m.target === 'production' && m.commands.includes(command) &&
    auth.approved === true && auth.phases.includes(r.phase) && digest(auth.independentAdmission) &&
    auth.independentAdmission !== m.approvalSha256 && policy.independentAdmission === auth.independentAdmission &&
    policy.kind === kind && policy.operationId === operationId && policy.command === command &&
    policy.target === m.target && policy.approvalSha256 === m.approvalSha256 && same(policy.manifest,m.manifest) &&
    policy.sessionPath === m.sessionPath && source.sessionPath === m.sessionPath && source.repository === '/opt/sabalanerp' &&
    policy.stageDecisionSha256 === stage.stageDecisionSha256 && policy.stageOperationId === stage.stageOperationId &&
    policy.phase === r.phase && policy.maintenanceSha256 === m.maintenanceSha256 &&
    source.maintenanceSha256 === m.maintenanceSha256 && source.operationId === operationId &&
    source.maintenance === 'closed' && source.recoveryHandoff === policy.recoveryHandoff &&
    (early ? !Object.hasOwn(source,'registryJournal') && policy.registryJournalSha256 === null :
      source.registryJournal === registry.toString('utf8')) && source.rollbackInventory === m.rollbackInventory &&
    source.initialMemberSha256 === restore.initialMemberSha256 && digest(source.initialMemberSha256) &&
    same(restore.readerRecovery,inputs.recovery.readerRecovery) && same(restore.legacy,inputs.recovery.legacy) &&
    restore.initialMemberSha256 === inputs.recovery.initialMemberSha256 &&
    ['deploymentId','releaseId','targetCommit','databaseOid','systemIdentifier'].every(k=>r[k] === m[k]) &&
    [validFrom,expiresAt,r.leaseExpiresAt].every(Number.isSafeInteger) && m.validFrom <= validFrom &&
    validFrom <= Date.now() && expiresAt <= Math.min(r.leaseExpiresAt,m.validUntil) && expiresAt > Date.now()+30000);
  const verifier = admissionHistoryVerifier();
  let historical;
  const images = early ? binding.images : [...new Set(source.fleet.map(item=>item.image))].sort();
  if (early) {
    check(r.phase === 'MUTATION_STARTED' && auth.independentAdmission !== m.returnAuthorization.independentAdmission &&
      !fs.readdirSync(incoming).length && same(binding,{command,action:'return',...source.cut,heartbeat:source.heartbeat,
        maintenanceSha256:m.maintenanceSha256,inventorySha256:source.inventorySha256,workerReference:source.workerReference,
        definitionSha256:inputs.recovery.readerRecovery.workerDefinitionSha256,recoveryReference:null,
        generation:0,journalAnchor:null,facts:source.facts,images,...stage}));
    historical = earlyHistory(r,rows,source,policy,restore,uid,capture,verifier);
  } else {
  const stagedIds = source.fleet.map(item=>item.container);
  const lateBinding={};
  if(Object.hasOwn(source,'stop')) lateBinding.stopSha256=sha(JSON.stringify(source.stop));
  if(Object.hasOwn(source,'closedPair')){
    const drain=rows.filter(row=>row.event==='biometric-readers-drained');
    check(drain.length===1 && same(source.closedPair.map(item=>item[3]),drain[0].details.terminalClaims));
    lateBinding.closedPairSha256=sha(JSON.stringify(source.closedPair));
  }
  check(stagedIds.length === 2 && source.fleet[0].service === 'backend' && source.fleet[1].role === 'erp-api' &&
    same(binding,{command,action:'return',...source.cut,heartbeat:source.heartbeat,maintenanceSha256:m.maintenanceSha256,
      inventorySha256:source.inventorySha256,workerReference:source.workerReference,
      definitionSha256:inputs.recovery.readerRecovery.workerDefinitionSha256,recoveryReference:source.recoveryReference,
      generation:1,journalAnchor:source.journalAnchor,stagedIds,images,...stage,...lateBinding}) &&
    [r.workerReference,r.recoveryReference,r.inventorySha256,r.definitionSha256,r.journalAnchor].every(digest) &&
    r.workerReference !== r.recoveryReference);
  checkSource({...r,containers:[...stagedIds].sort()},source);
  historical = returnHistory(r,rows,journal(registry),source,policy,restore,uid,capture,verifier);
  }
  const dir = storage+'/erp-worker-recovery';
  check(directory(dir,uid).dev === directory(storage,uid).dev);
  const ciphertext = capture(dir+'/'+r.workerReference+'.sabrec',uid,0o600,600000);
  check(sha(ciphertext) === r.workerReference);
  checkEnvelope(ciphertext);
  for (const {args,bytes} of captured) check(read(...args).equals(bytes));
  inputs.current();
  verifier.current();
  check(!fs.lstatSync(prefix+'.signed',{throwIfNoEntry:false}) && same(storageLock(),held) &&
    Date.now()+30000 < expiresAt);
  const proof = {format:'sabalan-biometric-carriers/v1',target:'production',operationId,releaseId:r.releaseId,
    recoveryReference:r.recoveryReference,rollback:binding,images,encryptedBackup:r.workerReference,
    independentReadback:sourceSha256,restore:restore.readerRecovery.restoreSha256,
    independentAdmission:auth.independentAdmission,validFrom,expiresAt};
  return {kind,operationId,requestSha256,policySha256:sha(raw),sourceSha256,expiresAt,proof,
    binding:{...binding,closureSha256:policy.closureSha256,rollbackReleaseSetSha256:policy.rollbackReleaseSetSha256},
    lateObservation:source.stop || source.closedPair || null,
    ...historical,ciphertext,readerRecovery:restore.readerRecovery,inventorySha256:r.inventorySha256,
    closureSha256:policy.closureSha256,recoveryReadySha256:policy.recoveryReadySha256,
    initialMemberSha256:restore.initialMemberSha256,rollbackInventory:policy.rollbackInventory};
}

export function withIndependentReturn(operationId,consume,requestedKind='enrolled-return') {
  try {
    const held = storageLock();
    const readFresh = ()=>inspectReturn(operationId,held,requestedKind);
    const facts = readFresh();
    compareWorkerBytes(facts,held,readFresh);
    const {kind,requestSha256,policySha256,sourceSha256,expiresAt,proof} = facts;
    check(consume(Object.freeze(structuredClone({kind,operationId,requestSha256,policySha256,sourceSha256,
      expiresAt,proof,binding:proof.rollback,lateObservation:facts.lateObservation}))) === undefined);
    check(same(readFresh(),facts));
  } catch { throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN'); }
}

export function withIndependentInitialization(operationId,kind,consume) {
  try {
    check(['installation-gate','installation','initial','installation-completion'].includes(kind));
    const inner = kind === 'installation' || kind === 'initial';
    const held = storageLock();
    const fresh = ()=>{
      const facts = inspect(operationId,kind,inner?'initialize':undefined);
      check(facts.kind === kind && facts.binding.command === (inner?'initialize':'installation-initialize') &&
        facts.expiresAt > Date.now()+30000 && same(held,storageLock()));
      return facts;
    };
    const facts = fresh();
    check(consume(Object.freeze(structuredClone(facts))) === undefined && same(facts,fresh()));
  } catch { throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN'); }
}
