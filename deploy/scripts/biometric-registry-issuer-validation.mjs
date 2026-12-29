/**
 * Independent backup owner only. A successful comparison grants no authority.
 * No signing, response construction, key access, CLI or caller-supplied policy.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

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
function read(file, uid, mode, limit) {
  const stat = fs.lstatSync(file, {bigint: true});
  check(stat.isFile() && stat.uid === BigInt(uid) && stat.nlink === 1n &&
    (stat.mode & 0o7777n) === BigInt(mode) && stat.size > 0n && stat.size <= BigInt(limit) &&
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

function installationBoundary(r, rows, policy, source, restore) {
  const first = rows[0], tail = rows.at(-1);
  const phases = rows.filter(row => row.event === 'phase-transition');
  const cuts = rows.filter(row => row.event === 'biometric-installation-prepared');
  const cut = cuts[0], d = cut.details;
  const inspecting = r.kind === 'interruption';
  check((inspecting ? r.command === 'inspect-installation' && r.action === 'verify' && digest(r.journalAnchor) :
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

function interruptionBoundary(r, entries, rows, restore, policy, source, uid) {
  const {status, preparation, history} = r.interruption;
  const {operationId, reference} = preparation;
  const completed = status === 'committed' || status === 'pointer-pending';
  check(digest(operationId) && operationId !== r.operationId &&
    (completed || status === 'sealed-absent' || status === 'published-pending') &&
    same(r.interruption, {status, preparation, history}) && same(source.interruption, r.interruption) &&
    same(policy.interruption, r.interruption) && entries.at(-1).hash === r.journalAnchor &&
    r.generation === Number(status === 'committed') &&
    r.recoveryReference === (status === 'committed' ? reference : null));
  initialJournal({...r, operationId, preparation}, entries.slice(0, 3), restore);
  const last = entries[3];
  check(entries.length === 3 ? !completed : entries.length === 4 &&
    last.event === (completed ? 'completed' : 'reconcile') && last.deploymentId === r.deploymentId &&
    last.phase === 'BIOMETRIC_REGISTRY' && last.details.actor === entries[0].details.actor &&
    last.details.operationId === operationId && last.details.action === 'initialize' &&
    last.details.previous === null && last.details.reference === reference && last.details.releaseId === r.releaseId);
  const {interruption, ...common} = r;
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
    const decision = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
    check(decision.kind === kind && decision.approved === true && decision.requestSha256 === sha(bytes) &&
      decision.proof.operationId === operationId && decision.proof.installation === r.installation &&
      decision.proof.initialMemberSha256 === restore.initialMemberSha256 &&
      same(history[kind], {requestSha256: sha(bytes), decisionSha256: sha(JSON.stringify(decision))}));
  }
}

// No path, expected checksum, approval flag or decision object is accepted
// from the caller. The two selectors locate a request and its separate custody.
function inspect(operationId, kind) {
  const installing = kind === 'installation' || kind === 'initial' || kind === 'interruption';
  check(digest(operationId) && (installing || ['carrier','deployment','compose'].includes(kind)));
  const held = storageLock();
  const uid = Number(execFileSync('/usr/bin/id', ['-u', 'sabalan-backup'], {
    env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'}, timeout: 2000, stdio: ['ignore','pipe','ignore'],
  }).toString().trim());
  check(uid !== 0 && directory(storage, uid).dev === directory(incoming, uid).dev);
  directory(custody, 0);
  const root = custody + '/' + operationId;
  directory(root, 0);
  const name = incoming + '/' + operationId + '-' + kind + '.json';
  const raw = read(name, uid, 0o600, 65536);
  const r = json(raw);
  const fields = ['format','kind','operationId','command','action','deploymentId','releaseId','targetCommit',
    'phase','generation','recoveryReference','leaseExpiresAt','heartbeat','journalAnchor','images','containers',
    'databaseOid','systemIdentifier'];
  if (kind === 'deployment') fields.push('deployment');
  if (kind === 'compose') fields.push('composeAction','direction','checkpointReference','image');
  if (installing) fields.push('installation');
  if (kind === 'initial') fields.push('preparation');
  if (kind === 'interruption') fields.push('interruption');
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
  let initial;
  if (installing) {
    installationBoundary(r, rows, policy, source, restore);
    if (kind === 'interruption') {
      interruptionBoundary(r, registry, rows, restore, policy, source, uid);
      refs.add(r.interruption.preparation.reference);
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
    initial = checkBoundary(r, rows);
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
}

export function validateIndependentBiometricRequest(operationId, kind) {
  try { inspect(operationId, kind); }
  catch { throw new Error('BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN'); }
}
