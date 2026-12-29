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

// A Compose call never uploads a request. The independent owner must already
// have authorized this exact transition under the live deployment heartbeat.
export function readComposeAdmission(remote, trust, binding) {
  const operationId = sha(Buffer.from(JSON.stringify(binding)));
  const signed = readDecision(path.join(remote, operationId + '-compose.signed'), trust);
  const proof = signed.proof;
  required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === 'compose' &&
    signed.approved === true && signed.requestSha256 === operationId && proof?.operationId === operationId &&
    proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
    proof.releaseId === binding.releaseId && proof.recoveryReference === binding.recoveryReference &&
    Number.isSafeInteger(proof.expiresAt) && proof.expiresAt > Date.now() &&
    proof.expiresAt <= binding.leaseExpiresAt && isDeepStrictEqual(proof.compose, binding) &&
    isDeepStrictEqual(proof.images, binding.images) &&
    [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest));
  return proof;
}

// Only bounded, signed answers from the independent mount are accepted.
// The request contains no environment, key material, workstation data or lease token.
export function independentRegistryReview({trust, store, local, remote, guard, challenge}) {
  const operationId = randomBytes(32).toString('hex');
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
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const dir = fs.openSync(local, 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    await store.assertAvailable(body.length);
    const receipt = await store.uploadVerified(file, name, sha(body));
    required(receipt.objectPath === target && receipt.checksum === sha(body) && receipt.size === body.length);
    const saved = fs.lstatSync(target);
    required(saved.isFile() && saved.nlink === 1 && saved.size === body.length &&
      fs.realpathSync(target) === target && fs.readFileSync(target).equals(body));
    await guard();
    return sha(body);
  }
  async function request(kind, fields) {
    required(!requests.has(kind));
    requests.set(kind, await send(kind, fields));
  }
  async function read(kind) {
    required(requests.has(kind));
    const file = path.join(remote, operationId + '-' + kind + '.signed');
    const deadline = Date.now() + 8000;
    while (!fs.lstatSync(file, {throwIfNoEntry: false})) {
      required(!decisions.has(kind) && Date.now() < deadline);
      await delay(200);
      await guard();
    }
    await guard();
    const signed = readDecision(file, trust);
    const proof = signed.proof;
    required(signed.format === 'sabalan-biometric-independent/v1' && signed.kind === kind &&
      signed.requestSha256 === requests.get(kind) && signed.approved === true &&
      proof?.operationId === operationId && proof.format === 'sabalan-biometric-carriers/v1' &&
      proof.target === 'production' && proof.releaseId === challenge.releaseId &&
      proof.recoveryReference === challenge.recoveryReference && Number.isSafeInteger(proof.expiresAt) &&
      proof.expiresAt > Date.now() && proof.expiresAt <= challenge.leaseExpiresAt &&
      [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest) &&
      isDeepStrictEqual(proof.images, challenge.images));
    if (decisions.has(kind)) required(isDeepStrictEqual(decisions.get(kind), proof));
    decisions.set(kind, structuredClone(proof));
    return proof;
  }
  return {operationId, request, read, seal: evidence => send('evidence', {evidence})};
}
