import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { FilesystemRemoteCheckpointStore, assertRemoteCheckpointFingerprint,
  readRemoteCheckpointFingerprint } from './deploymentCheckpointStorage';
import { encryptRecoveryArchiveForRecipients, decryptRecoveryArchive, sha256File } from './recoveryCrypto';

export interface BiometricStorage {
  localRoot: string;
  remoteRoot: string;
  memoryRoot: string;
  localKey: string;
  remotePublicKey: string;
}

export function requireRegistry(value: unknown): asserts value {
  if (!value) throw new Error('Protected registry evidence unavailable');
}

export async function syncRegistryPath(file: string) {
  const handle = await fs.open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function privateRegistryPath(file: string, directory = false, uid = process.getuid!()) {
  const stat = await fs.lstat(file);
  requireRegistry(path.isAbsolute(file) && await fs.realpath(file) === file &&
    stat.uid === uid && (stat.mode & 0o7777) === (directory ? 0o700 : 0o600) &&
    (directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1));
  return stat;
}

export const registryDigest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

export function biometricStorage(config: BiometricStorage, guard: () => Promise<true>) {
  const { localRoot, remoteRoot, memoryRoot, localKey, remotePublicKey } = config;
  const remote = new FilesystemRemoteCheckpointStore(remoteRoot);
  // The protected SSHFS mount exports /checkpoints owned by sabalan-backup.
  // Never apply that remote UID to local files or any other path.
  const mount = '/mnt/sabalanerp-independent-recovery';
  async function remoteOwner() {
    if (remoteRoot !== path.join(mount, 'biometric-registry')) return process.getuid!();
    const root = await fs.lstat(mount);
    requireRegistry(root.isDirectory() && await fs.realpath(mount) === mount &&
      (root.mode & 0o7777) === 0o700 && (await fs.lstat(remoteRoot)).dev === root.dev);
    return root.uid;
  }
  async function check() {
    await guard();
    const local = await privateRegistryPath(localRoot, true);
    const independent = await privateRegistryPath(remoteRoot, true, await remoteOwner());
    const scratch = await privateRegistryPath(memoryRoot, true);
    requireRegistry(new Set([local.dev, independent.dev, scratch.dev]).size === 3 &&
      (await fs.statfs(memoryRoot)).type === 0x01021994 && localKey && remotePublicKey);
  }

  // recoveryCrypto takes paths. Only the private, per-operation tmpfs may hold plaintext.
  async function inMemory<T>(work: (file: string) => Promise<T>) {
    const dir = await fs.mkdtemp(path.join(memoryRoot, 'registry-'));
    const file = path.join(dir, 'member');
    try { return await work(file); }
    finally {
      await fs.rm(file, { force: true });
      await fs.rmdir(dir);
    }
  }

  async function save(binding: object, bytes: Buffer) {
    await check();
    requireRegistry(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 525000);
    const space = await fs.statfs(localRoot);
    requireRegistry(space.bavail * space.bsize >= 600000);
    await remote.assertAvailable(600000);
    const encrypted = path.join(localRoot, randomUUID() + '.pending');
    await inMemory(async file => {
      const header = Buffer.from(JSON.stringify(binding) + '\n');
      requireRegistry(header.length <= 4096);
      await fs.writeFile(file, Buffer.concat([header, bytes]), { flag: 'wx', mode: 0o600 });
      await encryptRecoveryArchiveForRecipients(file, encrypted, [
        { keyId: 'local-rollback', passphrase: localKey },
        { keyId: 'remote-recovery', publicKeyPem: remotePublicKey },
      ]);
    });
    await fs.chmod(encrypted, 0o600);
    await syncRegistryPath(encrypted);
    const ref = await sha256File(encrypted);
    const name = ref + '.sabrec';
    const local = path.join(localRoot, name);
    await guard();
    // link is exclusive. Never replace a recovery object, including an incomplete upload.
    await fs.link(encrypted, local);
    await fs.unlink(encrypted);
    await syncRegistryPath(localRoot);
    const target = path.join(remoteRoot, name);
    for (const file of [target, target + '.uploading']) {
      await fs.lstat(file).then(() => requireRegistry(false), error => requireRegistry(error.code === 'ENOENT'));
    }
    const receipt = await remote.uploadVerified(local, name, ref);
    requireRegistry(receipt.objectPath === target && receipt.checksum === ref &&
      receipt.size === (await privateRegistryPath(local)).size);
    await assertRemoteCheckpointFingerprint(target, receipt.fingerprint);
    await guard();
    return ref;
  }

  async function open(ref: string, independent: boolean) {
    requireRegistry(registryDigest(ref));
    await check();
    const file = path.join(independent ? remoteRoot : localRoot, ref + '.sabrec');
    requireRegistry((await privateRegistryPath(file, false, independent ? await remoteOwner() : process.getuid!())).size <= 600000);
    const before = await readRemoteCheckpointFingerprint(file);
    return inMemory(async output => {
      await decryptRecoveryArchive(file, output, localKey, ref);
      await assertRemoteCheckpointFingerprint(file, before);
      const data = await fs.readFile(output);
      const offset = data.indexOf(10);
      requireRegistry(offset > 0 && offset < 4096 && data.length - offset - 1 <= 525000);
      const binding = JSON.parse(data.subarray(0, offset).toString('utf8'));
      await guard();
      return { binding, bytes: data.subarray(offset + 1) };
    });
  }
  return { save, open };
}
