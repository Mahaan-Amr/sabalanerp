import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { digest, required } from './biometric-registry-state.mjs';

const keyFile = '/etc/sabalan-runtime/biometric-admission.der';
const domain = Buffer.from('sabalan-biometric-independent/v1\n');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function admissionTrust() {
  const parent = fs.lstatSync(path.dirname(keyFile));
  required(parent.isDirectory() && parent.uid === 0 && !(parent.mode & 0o022));
  const read = () => readPinnedContent(keyFile, undefined, {privatePlan: true, maximum: 128});
  const der = read();
  const key = createPublicKey({key: der, format: 'der', type: 'spki'});
  required(key.asymmetricKeyType === 'ed25519' && key.export({type: 'spki', format: 'der'}).equals(der));
  return { key, current: () => required(read().equals(der)) };
}

function decode(value, maximum) {
  required(typeof value === 'string');
  const bytes = Buffer.from(value, 'base64');
  required(bytes.length > 0 && bytes.length <= maximum && bytes.toString('base64') === value);
  return bytes;
}

function readDecision(file, trust) {
  trust.current();
  const stat = fs.lstatSync(file);
  required(stat.isFile() && stat.nlink === 1 && stat.size <= 65536 && fs.realpathSync(file) === file);
  const fd = fs.openSync(file, fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY);
  let envelope;
  try {
    const buf = Buffer.alloc(65537);
    const n = fs.readSync(fd, buf);
    required(n === stat.size && n < buf.length);
    envelope = JSON.parse(buf.subarray(0, n).toString('utf8'));
  } finally { fs.closeSync(fd); }
  return verifyDecisionEnvelope(envelope, trust);
}

function verifyDecisionEnvelope(envelope, trust) {
  const payload = decode(envelope.payload, 45000);
  const signature = decode(envelope.signature, 64);
  required(signature.length === 64 && verify(null, Buffer.concat([domain, payload]), trust.key, signature));
  return JSON.parse(payload.toString('utf8'));
}

// Use one locally authorized public key for the entire archived chain.
// Neither the archive nor the caller can select a verification key.
export function admissionHistoryVerifier() {
  const trust = admissionTrust();
  return Object.freeze({
    current: trust.current,
    verify(envelope) {
      trust.current();
      const decision = verifyDecisionEnvelope(envelope, trust);
      trust.current();
      return decision;
    },
  });
}

// This controller receives no operation selector. Only a unique, already
// published request for the exact heartbeat can identify the decision.
// No store, scratch file, new operation ID, upload or wait path here.
export function interruptedDrainObservation({remote, trust, challenge, guard, step = false}) {
  required((challenge.command === 'installation-drain-recover' ||
    (!step && challenge.command === 'installation-drain-recovery-check')) &&
    challenge.phase === 'TRAFFIC_BLOCKED' && challenge.installation === null && digest(challenge.heartbeat));
  const kind = step ? 'reader-recovery-step' : 'installation-gate';
  const pattern = step ? /^([a-f0-9]{64})-reader-recovery-step\.json$/ : /^([a-f0-9]{64})-installation-gate\.json$/;
  const mount = fs.lstatSync(remote, {bigint: true});
  const identity = stat => [stat.dev, stat.ino, stat.uid, stat.mode, stat.nlink, stat.size, stat.ctimeNs, stat.mtimeNs];
  const bytes = file => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd, {bigint: true});
      required(st.isFile() && st.dev === mount.dev && st.uid === mount.uid && st.nlink === 1n &&
        !(st.mode & 0o077n) && st.size > 0n && st.size <= 65536n && fs.realpathSync(file) === file);
      const data = Buffer.alloc(65537);
      const size = fs.readSync(fd, data);
      const pin = identity(st);
      required(BigInt(size) === st.size && isDeepStrictEqual(identity(fs.fstatSync(fd, {bigint: true})), pin) &&
        isDeepStrictEqual(identity(fs.lstatSync(file, {bigint: true})), pin));
      return {raw: data.subarray(0, size), pin};
    } finally { fs.closeSync(fd); }
  };
  let retained;
  return Object.freeze({async read(selector) {
    required(selector === kind);
    await guard();
    let match;
    for (const name of fs.readdirSync(remote)) {
      const operationId = pattern.exec(name)?.[1];
      if (!operationId) continue;
      const expected = Buffer.from(JSON.stringify({format: 'sabalan-biometric-review/v1', kind, operationId,
        ...challenge}) + '\n');
      const file = path.join(remote, name);
      if (fs.lstatSync(file).size !== expected.length) continue;
      const request = bytes(file);
      if (!request.raw.equals(expected)) continue;
      required(!match);
      match = {operationId, request};
    }
    required(match);
    const {operationId, request} = match;
    const prefix = path.join(remote, operationId + '-' + kind);
    const decision = bytes(prefix + '.signed');
    const signed = verifyDecisionEnvelope(JSON.parse(decision.raw.toString('utf8')), trust);
    const proof = signed.proof;
    required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind && signed.approved === true &&
      signed.requestSha256 === sha(request.raw) && proof?.operationId === operationId &&
      proof.format === 'sabalan-biometric-' + kind + '/v1' && proof.target === 'production' &&
      isDeepStrictEqual(proof.binding, challenge) && digest(proof.independentAdmission) && digest(proof.recoveryHandoff) &&
      Number.isSafeInteger(proof.validFrom) && Number.isSafeInteger(proof.expiresAt) &&
      proof.validFrom <= Date.now() && proof.expiresAt <= challenge.reviewExpiresAt);
    // Only the host can select a rebind after validating the new Worker.
    // A gate, an unchanged Worker or any other step must omit even a null grant.
    if (Object.hasOwn(challenge, 'rebindWorkerSha256')) {
      required(step && challenge.stage === 'before' && digest(challenge.rebindWorkerSha256) &&
        proof.workerSha256 === challenge.rebindWorkerSha256 && digest(proof.rebindGrantSha256) &&
        isDeepStrictEqual(proof.carrier, challenge.exited));
    } else required(!Object.hasOwn(proof, 'rebindGrantSha256'));
    await guard();
    const current = {operationId, request, decision};
    retained ??= current;
    required(isDeepStrictEqual(current, retained) && isDeepStrictEqual(bytes(prefix + '.json'), request) &&
      isDeepStrictEqual(bytes(prefix + '.signed'), decision) && proof.expiresAt > Date.now() + 30000);
    return proof;
  }});
}

// The archived execution decision authenticates the intent, never a retry.
// The closing decision is separately signed under the next live heartbeat.
export function drainHistory(remote, trust, binding, closing, intent) {
  const operationId = closing.drainOperationId;
  required(digest(operationId) && operationId !== closing.operationId &&
    binding.command === 'installation-drain' && closing.heartbeat !== binding.heartbeat);
  const prefix = path.join(remote, operationId + '-installation-gate');
  const raw = Buffer.from(JSON.stringify({format: 'sabalan-biometric-review/v1', kind: 'installation-gate',
    operationId, ...binding}) + '\n');
  const file = prefix + '.json';
  const stat = fs.lstatSync(file);
  required(stat.isFile() && stat.nlink === 1 && stat.size === raw.length &&
    fs.realpathSync(file) === file && fs.readFileSync(file).equals(raw));
  const signed = readDecision(prefix + '.signed', trust);
  const p = signed.proof;
  required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === 'installation-gate' &&
    signed.approved === true && signed.requestSha256 === sha(raw) &&
    sha(JSON.stringify(signed)) === closing.drainDecisionSha256 &&
    p.operationId === operationId && p.target === 'production' && p.format === closing.format &&
    isDeepStrictEqual(p.binding, binding) && p.heartbeat === intent.heartbeat && p.unknownCount === 0 &&
    p.independentReadback === intent.admission && p.independentReadback !== closing.independentReadback &&
    p.recoveryReadySha256 === intent.recoveryReadySha256 && p.executorSha256 === intent.executorSha256 &&
    ['inventorySha256','rollbackInventory','recoveryHandoff','executorSha256','recoveryReadySha256',
      'drainIntentSha256','independentAdmission','rollbackReleaseSetSha256'].every(key => digest(p[key]) && p[key] === closing[key]) &&
    isDeepStrictEqual(p.manifest, closing.manifest) &&
    [p.validFrom,p.observedAt,p.readBackAt,p.expiresAt].every(Number.isSafeInteger) &&
    p.validFrom <= p.observedAt && p.observedAt < p.readBackAt && p.readBackAt < p.expiresAt &&
    p.expiresAt <= binding.reviewExpiresAt && p.readBackAt < closing.observedAt);
  return p;
}

// Historical signatures establish provenance only. A fresh interruption
// decision is mandatory even if both old decisions have yet to expire.
export function installationHistory(remote, trust, challenge, rows, preparation, cut, member) {
  return historyFor(remote, trust, challenge, rows, preparation, cut, member, ['installation','initial']);
}

export function installationStartHistory(remote, trust, challenge, rows, operationId, cut, member) {
  return historyFor(remote, trust, challenge, rows, {operationId}, cut, member, ['installation']);
}

function historyFor(remote, trust, challenge, rows, preparation, cut, member, kinds) {
  const {operationId} = preparation;
  required(digest(operationId));
  const history = {};
  let original, recoveryReadySha256;
  for (const kind of kinds) {
    const prefix = path.join(remote, operationId + '-' + kind);
    const file = prefix + '.json';
    const stat = fs.lstatSync(file);
    required(stat.isFile() && stat.nlink === 1 && stat.size <= 65536 && fs.realpathSync(file) === file);
    const raw = fs.readFileSync(file);
    const request = JSON.parse(raw.toString('utf8'));
    const beat = rows.find(row => row.hash === request.heartbeat);
    required(beat?.event === 'lease-heartbeat' && beat.phase === challenge.phase &&
      beat.sequence > cut.sequence && beat.sequence < rows.at(-1).sequence &&
      Date.parse(beat.details.leaseExpiresAt) === request.leaseExpiresAt);
    original ??= {heartbeat: request.heartbeat, leaseExpiresAt: request.leaseExpiresAt};
    const expected = {format: 'sabalan-biometric-review/v1', kind, operationId, ...challenge, ...original,
      ...(kind === 'initial' ? {preparation} : {})};
    required(raw.equals(Buffer.from(JSON.stringify(expected) + '\n')));
    const signed = readDecision(prefix + '.signed', trust);
    const p = signed.proof;
    recoveryReadySha256 ??= p.recoveryReadySha256;
    required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind &&
      signed.approved === true && signed.requestSha256 === sha(raw) && p?.operationId === operationId &&
      p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
      p.releaseId === challenge.releaseId && p.recoveryReference === null && p.installation === cut.hash &&
      p.closureSha256 === challenge.closureSha256 && digest(p.recoveryReadySha256) &&
      p.recoveryReadySha256 === recoveryReadySha256 &&
      p.initialMemberSha256 === member && isDeepStrictEqual(p.images, challenge.images) &&
      Number.isSafeInteger(p.expiresAt) && p.expiresAt > Date.parse(beat.at) && p.expiresAt <= original.leaseExpiresAt &&
      [p.encryptedBackup, p.independentReadback, p.restore, p.independentAdmission].every(digest) &&
      (kind === 'initial' ? p.encryptedBackup === preparation.reference && isDeepStrictEqual(p.preparation, preparation) :
        p.encryptedBackup === cut.details.legacyCheckpoint && p.independentReadback === cut.details.independentReadback));
    history[kind] = {requestSha256: sha(raw), decisionSha256: sha(JSON.stringify(signed))};
  }
  return history;
}

// A generation-one pointer attests neither upload nor readback. The writer
// may be the original installer or a separate, signed pointer recovery.
export function pointerEvidence({local, remote, trust, challenge, rows, record, journalAnchor, history, linkedTemporary,
  sessionPath, rollbackReleaseSetSha256, staged}) {
  const {operationId, reference} = record;
  const recoveries = root => fs.readdirSync(root).filter(name => name.endsWith('-pointer-recovery.json'));
  const names = recoveries(remote);
  required(names.length <= 1 && isDeepStrictEqual(names, recoveries(local)));
  const recovered = names.length === 1;
  const writer = recovered ? names[0].slice(0, -'-pointer-recovery.json'.length) : operationId;
  required(digest(writer) && (!recovered || writer !== operationId));
  const read = file => {
    const stat = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
    if (!stat) return null;
    required(stat.isFile() && stat.nlink === 1n && stat.size <= 65536n && (stat.mode & 0o7777n) === 0o600n &&
      fs.realpathSync(file) === file);
    const fd = fs.openSync(file, fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY);
    try {
      const bytes = fs.readFileSync(fd);
      const after = fs.lstatSync(file, {bigint: true});
      required(after.dev === stat.dev && after.ino === stat.ino && after.ctimeNs === stat.ctimeNs &&
        BigInt(bytes.length) === stat.size);
      return bytes;
    } finally { fs.closeSync(fd); }
  };
  const kind = recovered ? 'pointer-recovery' : 'installation';
  const name = writer + '-' + kind;
  const raw = read(path.join(remote, name + '.json'));
  required(raw && raw.equals(read(path.join(local, name + '.json'))));
  const request = JSON.parse(raw.toString('utf8'));
  const decision = readDecision(path.join(remote, name + '.signed'), trust);
  required(decision.approved === true && decision.kind === kind && decision.requestSha256 === sha(raw) &&
    decision.format === 'sabalan-biometric-independent/v1' && decision.proof.operationId === writer &&
    decision.proof.installation === challenge.installation && request.closureSha256 === challenge.closureSha256 &&
    decision.proof.closureSha256 === challenge.closureSha256 && digest(decision.proof.recoveryReadySha256));
  if (recovered) {
    const p = request.pointerRecovery;
    const beat = rows.find(row => row.hash === request.heartbeat);
    required(beat?.event === 'lease-heartbeat' && beat.phase === challenge.phase &&
      Date.parse(beat.details.leaseExpiresAt) === request.leaseExpiresAt &&
      isDeepStrictEqual(request, {format: 'sabalan-biometric-review/v1', kind, operationId: writer, ...challenge,
        command: 'reconcile-installation-pointer', action: 'reconcile', heartbeat: beat.hash,
        leaseExpiresAt: request.leaseExpiresAt, journalAnchor, pointerRecovery: p,
        interruption: {status: 'pointer-pending', preparation: record, history}}) &&
      p.operationId === operationId && p.generation === 1 && p.recoveryReference === reference &&
      p.preparedAnchor === record.journalAnchor && p.journalAnchor === journalAnchor &&
      p.installation === challenge.installation && p.heartbeat === beat.hash &&
      isDeepStrictEqual(decision.proof.pointerRecovery, p));
    for (const root of [local, remote]) required(!read(path.join(root, operationId + '-evidence.json')) &&
      !read(path.join(root, operationId + '-evidence.json.uploading')));
  } else required(sha(raw) === history.installation.requestSha256 && !linkedTemporary);
  const evidence = {installation: challenge.installation, ...(recovered ? {operationId} : {}),
    generation: 1, recoveryReference: reference, journalAnchor, ...(recovered ? {result: 'pointer-recovered'} : {})};
  const expected = Buffer.from(JSON.stringify({...request, kind: 'evidence', evidence}) + '\n');
  const file = writer + '-evidence.json';
  const source = read(path.join(local, file));
  const copy = read(path.join(remote, file));
  const upload = read(path.join(remote, file + '.uploading'));
  required(!read(path.join(local, file + '.uploading')) &&
    (!source || expected.subarray(0, source.length).equals(source)) &&
    (!copy || (source?.equals(expected) && copy.equals(expected) && !upload)) &&
    (!upload || (source?.equals(expected) && expected.subarray(0, upload.length).equals(upload))) &&
    (!linkedTemporary || (!source && !copy && !upload)));
  // The outer review has its own random operation ID. The journal stores
  // the inner ID, so select a unique archived request by the entire result.
  // Historical validity is checked at append time, never used as a live grant.
  const receipts = rows.filter(row => row.event === 'biometric-installation-completed');
  if (receipts.length) {
    const [receipt] = receipts;
    const {deploymentId, releaseId, targetCommit, phase, installation, closureSha256, databaseOid, systemIdentifier} = challenge;
    const {heartbeat, leaseExpiresAt: reviewExpiresAt} = request;
    const beat = rows[receipt.sequence - 2];
    const cut = rows.find(row => row.hash === installation);
    const at = Date.parse(receipt.at);
    const completed = {installation, operationId, generation: 1, recoveryReference: reference, journalAnchor};
    const {independentReadback} = receipt.details;
    required(receipts.length === 1 && !recovered && copy && digest(rollbackReleaseSetSha256) &&
      receipt.deploymentId === deploymentId && receipt.phase === phase && phase === 'MUTATION_STARTED' &&
      beat.event === 'lease-heartbeat' && beat.phase === phase && beat.hash === heartbeat &&
      receipt.previousHash === heartbeat && beat.sequence > cut.sequence &&
      Date.parse(beat.at) <= at && at < reviewExpiresAt && digest(independentReadback) &&
      independentReadback !== cut.details.independentReadback &&
      isDeepStrictEqual(receipt.details, {format: 'sabalan-biometric-installation-completed/v1',
        releaseId, targetCommit, ...completed, independentReadback}));
    const root = path.dirname(remote);
    const maintenanceSha256 = rows[0].details.maintenanceImages.planSha256;
    const command = 'installation-initialize';
    let matched = false;
    for (const filename of fs.readdirSync(root)) {
      const outer = /^([a-f0-9]{64})-installation-completion\.json$/.exec(filename)?.[1];
      if (!outer) continue;
      const bytes = read(path.join(root, filename));
      const candidate = JSON.parse(bytes);
      if (!isDeepStrictEqual(candidate.completed, completed)) continue;
      const {approvalSha256} = candidate;
      required(!matched && digest(approvalSha256) && outer !== operationId);
      const input = {repository: '/opt/sabalanerp', sessionPath, phase, command, approvalSha256, maintenanceSha256,
        deploymentId, releaseId, targetCommit, heartbeat, installation};
      const installationRequestSha256 = sha(JSON.stringify(Object.keys(input).sort().map(key => [key, input[key]])));
      const binding = {command, phase, approvalSha256, maintenanceSha256, rollbackReleaseSetSha256,
        closureSha256, installationRequestSha256, deploymentId, releaseId, targetCommit, heartbeat, installation,
        databaseOid, systemIdentifier, reviewExpiresAt};
      let gate;
      for (const kind of ['installation-gate','installation-completion']) {
        const prefix = path.join(root, outer + '-' + kind);
        const body = Buffer.from(JSON.stringify({format: 'sabalan-biometric-review/v1', kind, operationId: outer,
          ...binding, ...(gate ? {completed} : {})}) + '\n');
        required(body.equals(read(prefix + '.json')));
        const signed = readDecision(prefix + '.signed', trust);
        const proof = signed.proof;
        required(signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
          signed.kind === kind && signed.requestSha256 === sha(body) && proof.operationId === outer &&
          proof.format === 'sabalan-biometric-installation-gate/v1' && proof.target === 'production' &&
          isDeepStrictEqual(proof.binding, binding) && proof.independentAdmission === approvalSha256 &&
          proof.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 && proof.closureSha256 === closureSha256 &&
          proof.recoveryReadySha256 === decision.proof.recoveryReadySha256 && digest(proof.recoveryHandoff) &&
          digest(proof.stagedOperationId) && proof.stagedOperationId !== outer &&
          proof.stagedOperationId !== operationId && digest(proof.stagedFleetSha256) &&
          staged && proof.stagedOperationId === staged.operationId && proof.stagedFleetSha256 === staged.stagedFleetSha256 &&
          proof.recoveryReadySha256 === staged.recoveryReadySha256 && proof.recoveryHandoff === staged.recoveryHandoff &&
          Number.isSafeInteger(proof.validFrom) && Number.isSafeInteger(proof.expiresAt) &&
          proof.validFrom <= at && at < proof.expiresAt && proof.expiresAt <= reviewExpiresAt);
        if (!gate) {
          required(['legacyCheckpoint','rollbackInventory','independentReadback'].every(key => proof[key] === cut.details[key]));
          gate = proof;
        } else required(proof.recoveryHandoff === gate.recoveryHandoff && proof.expiresAt <= gate.expiresAt &&
          proof.stagedOperationId === gate.stagedOperationId && proof.stagedFleetSha256 === gate.stagedFleetSha256 &&
          isDeepStrictEqual(proof.completed, completed) && proof.independentReadback === independentReadback);
      }
      matched = true;
    }
    required(matched);
    trust.current();
  }
  return {writer, requestSha256: sha(raw), linkedTemporary,
    localSha256: source && sha(source), remoteSha256: copy && sha(copy), uploadSha256: upload && sha(upload)};
}

// Only bounded, signed answers from the independent mount are accepted.
// The request contains no environment, key material, workstation data or lease token.
export function independentRegistryReview({trust, store, local, remote, guard, challenge}) {
  required(challenge.command !== 'installation-drain-recovery-check');
  const operationId = randomBytes(32).toString('hex');
  const gate = kind => ['installation-gate','installation-staged','installation-completion'].includes(kind);
  const transient = kind => gate(kind) || kind === 'compose' || kind === 'early-interruption';
  const requests = new Map();
  const decisions = new Map();
  async function send(kind, fields) {
    await guard();
    const body = Buffer.from(JSON.stringify({format: 'sabalan-biometric-review/v1', kind, operationId,
      ...challenge, ...fields}) + '\n');
    const name = operationId + '-' + kind + '.json';
    const file = path.join(local, name);
    const target = path.join(remote, name);
    required(!fs.lstatSync(target, {throwIfNoEntry: false}) &&
      !fs.lstatSync(target + '.uploading', {throwIfNoEntry: false}));
    if (transient(kind) || ['installation','initial','interruption','pointer-recovery'].includes(kind)) required(body.length <= 65536 &&
      !fs.lstatSync(path.join(remote, operationId + '-' + kind + '.signed'), {throwIfNoEntry: false}));
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      const dir = fs.openSync(local, 'r');
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      await store.assertAvailable(body.length);
      if (transient(kind) || ['installation','initial','interruption','pointer-recovery'].includes(kind)) await guard();
      const receipt = await store.uploadVerified(file, name, sha(body));
      required(receipt.objectPath === target && receipt.checksum === sha(body) && receipt.size === body.length);
      const saved = fs.lstatSync(target);
      required(saved.isFile() && saved.nlink === 1 && saved.size === body.length &&
        fs.realpathSync(target) === target && fs.readFileSync(target).equals(body));
      await guard();
      return sha(body);
    } finally {
      if (transient(kind)) fs.unlinkSync(file);
    }
  }
  async function request(kind, fields) {
    required(!requests.has(kind));
    requests.set(kind, await send(kind, fields));
  }
  async function read(kind) {
    required(requests.has(kind));
    const file = path.join(remote, operationId + '-' + kind + '.signed');
    const deadline = performance.now() + 8000;
    const expires = gate(kind) ? challenge.reviewExpiresAt : challenge.leaseExpiresAt;
    const timely = () => required(performance.now() < deadline && Date.now() + 30000 < expires);
    while (!fs.lstatSync(file, {throwIfNoEntry: false})) {
      required(!decisions.has(kind));
      timely();
      await delay(200);
      await guard();
    }
    await guard();
    timely();
    const signed = readDecision(file, trust);
    if (transient(kind) || ['installation','initial','interruption','pointer-recovery'].includes(kind)) {
      if (kind === 'compose') required(isDeepStrictEqual(signed.proof?.compose, challenge));
      await guard();
      timely();
    }
    const proof = signed.proof;
    required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind &&
      signed.requestSha256 === requests.get(kind) && signed.approved === true &&
      proof?.operationId === operationId && proof.target === 'production' && Number.isSafeInteger(proof.expiresAt) &&
      proof.expiresAt > Date.now() && proof.expiresAt <= expires);
    if (challenge.closureSha256 !== undefined) required(digest(challenge.closureSha256) &&
      proof.closureSha256 === challenge.closureSha256 && digest(proof.recoveryReadySha256) &&
      [...decisions.values()].every(item => item.recoveryReadySha256 === proof.recoveryReadySha256));
    if (kind === 'installation-gate' && challenge.command === 'installation-stage') {
      const evidence = proof.readerRecovery;
      required(evidence?.format === 'sabalan-biometric-reader-recovery/v1' &&
        digest(evidence.workerDefinitionSha256) && sha(JSON.stringify(evidence)) === proof.recoveryReadySha256 &&
        evidence.inventorySha256 === proof.inventorySha256 && evidence.rollbackInventory === proof.rollbackInventory &&
        evidence.rollbackReleaseSetSha256 === challenge.rollbackReleaseSetSha256);
    }
    if (gate(kind)) {
      required(proof.format === 'sabalan-biometric-installation-gate/v1' &&
        isDeepStrictEqual(proof.binding, challenge) && digest(proof.recoveryHandoff) &&
        digest(proof.independentAdmission) && Number.isSafeInteger(proof.validFrom) &&
        proof.validFrom <= Date.now() && proof.validFrom < proof.expiresAt);
    } else required(proof.format === 'sabalan-biometric-carriers/v1' &&
      proof.releaseId === challenge.releaseId && proof.recoveryReference === challenge.recoveryReference &&
      [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest) &&
      isDeepStrictEqual(proof.images, challenge.images));
    if (decisions.has(kind)) required(isDeepStrictEqual(decisions.get(kind), proof));
    decisions.set(kind, structuredClone(proof));
    return proof;
  }
  return {operationId, request, read, seal: evidence => send('evidence', {evidence})};
}
