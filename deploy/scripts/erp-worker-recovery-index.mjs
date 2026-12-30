import { readPreviousWorkerIdentity } from './erp-worker-definition.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { captureWorkerRecoveryMember, readWorkerRecoveryMember } from './erp-worker-recovery-member.mjs';

const local = '/var/lib/sabalanerp/erp-worker-recovery';
const mount = '/mnt/sabalanerp-independent-recovery';
const remote = mount + '/erp-worker-recovery';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_WORKER_RECOVERY_INDEX_UNPROVEN');
function requireIndex(ok) {
  if (!ok) throw failure();
}

function roots() {
  const identities = new Map();
  for (const dir of ['/var', '/var/lib', '/var/lib/sabalanerp', local, '/mnt', mount, remote]) {
    const stat = fs.lstatSync(dir, { bigint: true });
    const independent = dir === mount || dir === remote;
    requireIndex(stat.isDirectory() && fs.realpathSync(dir) === dir && !(stat.mode & 0o022n) &&
      (independent || stat.uid === 0n));
    if (independent || dir === local) requireIndex((stat.mode & 0o7777n) === 0o700n);
    identities.set(dir, [stat.dev, stat.ino, stat.uid]);
  }
  const [device, , uid] = identities.get(mount);
  requireIndex(device !== identities.get(local)[0] && device === identities.get(remote)[0] && uid === identities.get(remote)[2]);
  return identities;
}

const identity = s => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.ctimeNs, s.mtimeNs];
function readPrivate(file, directory, mode, limit) {
  const stat = fs.lstatSync(file, { bigint: true });
  requireIndex(stat.isFile() && stat.nlink === 1n && stat.dev === directory[0] && stat.uid === directory[2] &&
    (stat.mode & 0o7777n) === mode && stat.size > 0n && stat.size <= BigInt(limit));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const pin = identity(stat);
    requireIndex(same(identity(fs.fstatSync(fd, { bigint: true })), pin));
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      requireIndex(n > 0);
      offset += n;
    }
    requireIndex(same(identity(fs.fstatSync(fd, { bigint: true })), pin) &&
      same(identity(fs.lstatSync(file, { bigint: true })), pin));
    return { bytes, pin };
  } finally { fs.closeSync(fd); }
}

function ciphertextPins(directories, reference, localRoot) {
  return [local, remote].map(root => {
    const { bytes, pin } = readPrivate(path.join(root === local ? localRoot : remote, reference + '.sabrec'),
      directories.get(root), 0o600n, 600000);
    try {
      requireIndex(sha(bytes) === reference);
      return pin;
    } finally { bytes.fill(0); }
  });
}

// The stage request can name an object before its signed decision exists.
// This locator grants no trust in the definition or decryptability. The
// original owner must still open both copies with the independent pins.
export function workerStageLocator(inventorySha256) {
  try {
    requireIndex(process.platform === 'linux' && process.geteuid() === 0 && digest(inventorySha256));
    const directories = roots();
    const file = path.join(local, inventorySha256 + '.index.json');
    const read = () => readPrivate(file, directories.get(local), 0o400n, 1024);
    const original = read();
    const {definitionSha256, reference} = JSON.parse(original.bytes.toString('utf8'));
    requireIndex(digest(definitionSha256) && digest(reference) &&
      original.bytes.equals(Buffer.from(JSON.stringify({format:'sabalan-erp-worker-recovery-index/v1',
        inventorySha256, definitionSha256, reference}) + '\n')));
    const recheck = () => requireIndex(same(roots(), directories) && same(read(), original));
    recheck();
    // The full index borrow proves decryption. Keep both of those same
    // ciphertext objects pinned while the original container is absent.
    function retainCopies() {
      recheck();
      const pins = ciphertextPins(directories, reference, local);
      recheck();
      return () => {
        recheck();
        requireIndex(same(ciphertextPins(directories, reference, local), pins));
        recheck();
      };
    }
    return Object.freeze({reference, recheck, retainCopies});
  } catch {
    throw failure();
  }
}

// The private installation owner supplies the same guarded store and verified
// pin reader as capture. Never accept a path, plaintext or pin from the index.
async function withIndex(owner, install, observation, inputs, consume) {
  let dir;
  try {
    requireIndex(process.platform === 'linux' && process.geteuid() === 0);
    const { guard, storage, inventory, readVerifiedDefinitionPin } = owner;
    requireIndex(await guard() === true);
    const directories = roots();
    const localDir = directories.get(local);
    const inventorySha256 = sha(JSON.stringify(inventory));
    const { definitionSha256 } = await readVerifiedDefinitionPin();
    requireIndex(digest(definitionSha256));
    const check = async () => {
      requireIndex(await guard() === true);
      const pin = await readVerifiedDefinitionPin();
      requireIndex(pin.inventorySha256 === inventorySha256 && pin.definitionSha256 === definitionSha256 &&
        await guard() === true && sha(JSON.stringify(inventory)) === inventorySha256 && same(roots(), directories));
    };
    await check();
    dir = fs.openSync(local, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(dir, { bigint: true });
    requireIndex(opened.dev === localDir[0] && opened.ino === localDir[1]);
    const base = '/proc/self/fd/' + dir;
    const file = path.join(base, inventorySha256 + '.index.json');
    const read = () => readPrivate(file, localDir, 0o400n, 1024);
    if (install) requireIndex(!fs.lstatSync(file, { throwIfNoEntry: false }));
    const original = install ? null : read();
    // Capture already decrypts both copies and compares them with the
    // canonical input. Never accept a caller-provided digest in its place.
    const reference = install
      ? await captureWorkerRecoveryMember(owner, observation, inputs)
      : JSON.parse(original.bytes.toString('utf8')).reference;
    requireIndex(digest(reference));
    const record = Buffer.from(JSON.stringify({ format: 'sabalan-erp-worker-recovery-index/v1',
      inventorySha256, definitionSha256, reference }) + '\n');
    if (original) requireIndex(original.bytes.equals(record));
    const objects = () => ciphertextPins(directories, reference, base);
    const pins = objects();
    if (!install) await readWorkerRecoveryMember({ guard, storage, inventory, readVerifiedDefinitionPin }, reference, async bytes => {
      requireIndex(sha(bytes) === definitionSha256);
      const previous = readPreviousWorkerIdentity(bytes, inventory, {inventorySha256, definitionSha256});
      if (consume !== undefined) {
        requireIndex(typeof consume === 'function' && same(objects(), pins) && same(read(), original));
        await check();
        requireIndex(await consume(bytes, previous) === undefined && sha(bytes) === definitionSha256);
      }
    });
    await check();
    requireIndex(same(objects(), pins));
    if (install) {
      // Only remove our own temporary link after exclusive publication.
      // A stale index or a competing writer cannot be overwritten.
      const temp = path.join(base, '.' + randomBytes(24).toString('hex') + '.pending');
      const fd = fs.openSync(temp, 'wx', 0o400);
      try {
        fs.writeFileSync(fd, record);
        fs.fsyncSync(fd);
        await check();
        const staged = readPrivate(temp, localDir, 0o400n, 1024);
        requireIndex(staged.bytes.equals(record) && same(staged.pin, identity(fs.fstatSync(fd, { bigint: true }))) &&
          same(objects(), pins));
        fs.linkSync(temp, file);
        fs.unlinkSync(temp);
        fs.fsyncSync(dir);
      } finally { fs.closeSync(fd); }
    }
    const installed = read();
    requireIndex(installed.bytes.equals(record) && (!original || same(installed.pin, original.pin)));
    await check();
    requireIndex(same(objects(), pins) && same(read(), installed));
    return reference;
  } catch {
    throw failure();
  } finally {
    if (dir !== undefined) {
      try { fs.closeSync(dir); } catch { throw failure(); }
    }
  }
}

export function captureIndexedWorker(owner, observation, inputs) {
  return withIndex(owner, true, observation, inputs);
}

// Resolves an existing reference only. Neither read proves remote decryption,
// restore readiness, stop authority or permission to replace a carrier.
export function readWorkerRecoveryIndex(owner, consume) {
  return withIndex(owner, false, undefined, undefined, consume);
}
