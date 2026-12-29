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
  const payload = decode(envelope.payload, 45000);
  required(verify(null, Buffer.concat([domain, payload]), trust.key, decode(envelope.signature, 64)));
  return JSON.parse(payload.toString('utf8'));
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
  let original;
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
    required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind &&
      signed.approved === true && signed.requestSha256 === sha(raw) && p?.operationId === operationId &&
      p.format === 'sabalan-biometric-carriers/v1' && p.target === 'production' &&
      p.releaseId === challenge.releaseId && p.recoveryReference === null && p.installation === cut.hash &&
      p.initialMemberSha256 === member && isDeepStrictEqual(p.images, challenge.images) &&
      Number.isSafeInteger(p.expiresAt) && p.expiresAt > Date.parse(beat.at) && p.expiresAt <= original.leaseExpiresAt &&
      [p.encryptedBackup, p.independentReadback, p.restore, p.independentAdmission].every(digest) &&
      (kind === 'initial' ? p.encryptedBackup === preparation.reference && isDeepStrictEqual(p.preparation, preparation) :
        p.encryptedBackup === cut.details.legacyCheckpoint && p.independentReadback === cut.details.independentReadback));
    history[kind] = {requestSha256: sha(raw), decisionSha256: sha(JSON.stringify(signed))};
  }
  return history;
}

// Only bounded, signed answers from the independent mount are accepted.
// The request contains no environment, key material, workstation data or lease token.
export function independentRegistryReview({trust, store, local, remote, guard, challenge}) {
  const operationId = randomBytes(32).toString('hex');
  const gate = kind => kind === 'installation-gate' || kind === 'installation-completion';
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
