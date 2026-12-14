import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual, promisify } from 'node:util';
import { assertRemoteCheckpointFingerprint, FilesystemRemoteCheckpointStore, type RemoteCheckpointFingerprint } from './deploymentCheckpointStorage';
import { decryptRecoveryArchive, encryptRecoveryArchiveForRecipients, sha256File } from './recoveryCrypto';

const execFileAsync = promisify(execFile);
const recordName = 'inquiry-retirement.json';
const digest = /^[a-f0-9]{64}$/;
const operation = /^deploy-[a-zA-Z0-9._-]{1,120}$/;

export type InquiryRetirementReceipt = {
  format: 'sabalan-retired-inquiry-archive/v1';
  deploymentId: string;
  rollbackCheckpointSha256: string;
  plaintextSqliteSha256: string;
  archiveSha256: string;
  remoteFingerprint: RemoteCheckpointFingerprint;
};

function objectKey(deploymentId: string): string {
  if (!operation.test(deploymentId)) throw new Error('Invalid Inquiry retirement operation.');
  // Retired application data has its own recovery lifetime. Regular checkpoint
  // rotation only considers .sabrec objects and their metadata.
  return 'inquiry-retirement/' + deploymentId + '.sqlite.encrypted';
}

function parseReceipt(value: any): InquiryRetirementReceipt {
  if (value?.format !== 'sabalan-retired-inquiry-archive/v1'
      || typeof value.deploymentId !== 'string' || !operation.test(value.deploymentId)
      || ![value.rollbackCheckpointSha256, value.plaintextSqliteSha256, value.archiveSha256]
        .every(field => typeof field === 'string' && digest.test(field))
      || !Number.isSafeInteger(value.remoteFingerprint?.size)
      || value.remoteFingerprint.size <= 0 || !Number.isFinite(value.remoteFingerprint?.mtimeMs)) {
    throw new Error('Invalid Inquiry retirement archive receipt.');
  }
  return value;
}

export async function readInquiryRetirementReceipt(coordination: string): Promise<InquiryRetirementReceipt> {
  const file = path.join(coordination, recordName);
  if (!(await fs.lstat(file)).isFile()) throw new Error('Inquiry retirement receipt is not a regular file.');
  return parseReceipt(JSON.parse(await fs.readFile(file, 'utf8')));
}

export async function verifyArchivedInquiry(coordination: string, remoteRoot: string, expected?: {
  deploymentId: string; rollbackCheckpointSha256: string;
}): Promise<InquiryRetirementReceipt> {
  const receipt = await readInquiryRetirementReceipt(coordination);
  if (expected && (receipt.deploymentId !== expected.deploymentId || receipt.rollbackCheckpointSha256 !== expected.rollbackCheckpointSha256)) {
    throw new Error('Inquiry retirement archive belongs to another checkpoint.');
  }
  await verifiedRemoteArchivePath(remoteRoot, receipt);
  return receipt;
}

async function verifiedRemoteArchivePath(remoteRoot: string, receipt: InquiryRetirementReceipt): Promise<string> {
  const key = objectKey(receipt.deploymentId);
  const remote = new FilesystemRemoteCheckpointStore(remoteRoot);
  const remotePath = path.join(remoteRoot, key);
  // Reject a substituted symlink even if the file behind it shares a timestamp.
  if (!(await fs.lstat(remotePath)).isFile()) throw new Error('Missing Inquiry retirement object.');
  await assertRemoteCheckpointFingerprint(remotePath, receipt.remoteFingerprint);
  if (!isDeepStrictEqual(await remote.readMetadata(key + '.json'), receipt)) {
    throw new Error('The independent Inquiry archive receipt changed.');
  }
  return remotePath;
}

export async function verifyIndependentInquiryArchive(remoteRoot: string, evidence: unknown, remoteKey: string) {
  if (!path.isAbsolute(remoteRoot)) throw new Error('The independent Inquiry archive root is required.');
  const receipt = parseReceipt(evidence);
  const workDir = await fs.mkdtemp(path.join(tmpdir(), 'inquiry-archive-drill-'));
  try {
    const staged = path.join(workDir, 'inquiry.sqlite');
    await verifyRemoteArchiveBytes(remoteRoot, receipt, async archive => {
      await decryptRecoveryArchive(archive, staged, remoteKey, receipt.archiveSha256);
      const sqlite = await execFileAsync('sqlite3', ['-readonly', staged, 'PRAGMA integrity_check;'], { timeout: 30_000, windowsHide: true });
      if (sqlite.stdout.trim() !== 'ok' || await sha256File(staged) !== receipt.plaintextSqliteSha256) {
        throw new Error('The independent Inquiry restore did not match the retirement archive.');
      }
    });
    return { archiveSha256: receipt.archiveSha256, plaintextSqliteSha256: receipt.plaintextSqliteSha256 };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

// A receipt's mtime is measured through the writer's mount. Verify the same
// bytes and receipt on the reader's view, and compare timestamps only within it.
async function verifyRemoteArchiveBytes(
  root: string, receipt: InquiryRetirementReceipt, verify: (archive: string) => Promise<unknown>,
) {
  if (!path.isAbsolute(root)) throw new Error('The independent Inquiry archive root is required.');
  const remoteRoot = await fs.realpath(root);
  const key = objectKey(receipt.deploymentId);
  const archive = path.join(remoteRoot, key);
  const sidecar = archive + '.json';
  const remote = new FilesystemRemoteCheckpointStore(remoteRoot);
  async function fingerprint(file: string) {
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || await fs.realpath(file) !== file) throw new Error('Unsafe independent Inquiry archive path.');
    return { size: stat.size, mtime: stat.mtimeNs, ctime: stat.ctimeNs, dev: stat.dev, ino: stat.ino };
  }
  const before = await Promise.all([fingerprint(archive), fingerprint(sidecar)]);
  if (before[0].size !== BigInt(receipt.remoteFingerprint.size)
    || !isDeepStrictEqual(await remote.readMetadata(key + '.json'), receipt)) {
    throw new Error('The independent Inquiry archive evidence changed.');
  }
  await verify(archive);
  if (!isDeepStrictEqual(before, await Promise.all([fingerprint(archive), fingerprint(sidecar)]))) {
    throw new Error('The independent Inquiry archive changed during verification.');
  }
}

async function checkRestoredReceiptIdentity(coordination: string, receipt: InquiryRetirementReceipt) {
  const existing = await readInquiryRetirementReceipt(coordination).catch(error => {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  });
  if (existing && !isDeepStrictEqual(existing, receipt)) {
    throw new Error('The restored Inquiry retirement receipt conflicts with existing coordination.');
  }
  return Boolean(existing);
}

export async function prepareInquiryRetirementRestore(coordination: string, remoteRoot: string, authenticatedReceipt: unknown) {
  if (authenticatedReceipt === undefined) return undefined;
  const receipt = parseReceipt(authenticatedReceipt);
  await checkRestoredReceiptIdentity(coordination, receipt);
  await verifyRemoteArchiveBytes(remoteRoot, receipt, async archive => {
    if (await sha256File(archive) !== receipt.archiveSha256) {
      throw new Error('The independent Inquiry archive checksum differs from the authenticated receipt.');
    }
  });
  return receipt;
}

export async function installRestoredInquiryRetirement(coordination: string, remoteRoot: string, authenticatedReceipt: unknown) {
  const receipt = await prepareInquiryRetirementRestore(coordination, remoteRoot, authenticatedReceipt);
  if (!receipt) return;
  if (!await checkRestoredReceiptIdentity(coordination, receipt)) {
    const staging = await fs.mkdtemp(path.join(coordination, '.inquiry-retirement-restore-'));
    try {
      const staged = path.join(staging, recordName);
      await fs.writeFile(staged, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
      try {
        await fs.link(staged, path.join(coordination, recordName));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!await checkRestoredReceiptIdentity(coordination, receipt)) throw error;
      }
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  if (process.platform !== 'win32') {
    const directory = await fs.open(coordination, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
}

export async function publishInquiryRetirementArchive(input: {
  deploymentId: string; rollbackCheckpointSha256: string; expectedSqliteSha256: string;
  coordination: string; remoteRoot: string; workDir: string; sourceSqlite: string;
  localKey: string; remotePublicKey: string;
}): Promise<InquiryRetirementReceipt> {
  const key = objectKey(input.deploymentId);
  const remote = new FilesystemRemoteCheckpointStore(input.remoteRoot);
  const archivePath = path.join(input.remoteRoot, key);
  for (const file of [archivePath, archivePath + '.json']) {
    const present = await fs.lstat(file).then(() => true).catch(error => {
      if (error?.code === 'ENOENT') return false;
      throw error;
    });
    if (present) throw new Error('An existing retirement archive cannot be replaced.');
  }
  const encrypted = path.join(input.workDir, 'inquiry.sqlite.encrypted');
  const staged = path.join(input.workDir, 'verified-inquiry.sqlite');
  await encryptRecoveryArchiveForRecipients(input.sourceSqlite, encrypted, [
    { keyId: 'local-rollback', passphrase: input.localKey },
    { keyId: 'remote-recovery', publicKeyPem: input.remotePublicKey },
  ]);
  const archiveSha256 = await sha256File(encrypted);
  await decryptRecoveryArchive(encrypted, staged, input.localKey, archiveSha256);
  const sqlite = await execFileAsync('sqlite3', ['-readonly', staged, 'PRAGMA integrity_check;'], { timeout: 30_000, windowsHide: true });
  const plaintextSqliteSha256 = await sha256File(staged);
  if (sqlite.stdout.trim() !== 'ok' || plaintextSqliteSha256 !== input.expectedSqliteSha256) {
    throw new Error('Retired Inquiry data differs from the verified rollback checkpoint.');
  }
  await remote.assertAvailable((await fs.stat(encrypted)).size);
  const uploaded = await remote.uploadVerified(encrypted, key, archiveSha256);
  const receipt = parseReceipt({
    format: 'sabalan-retired-inquiry-archive/v1',
    deploymentId: input.deploymentId,
    rollbackCheckpointSha256: input.rollbackCheckpointSha256,
    plaintextSqliteSha256,
    archiveSha256,
    remoteFingerprint: uploaded.fingerprint,
  });
  const data = JSON.stringify(receipt, null, 2) + '\n';
  await fs.writeFile(uploaded.objectPath + '.json', data, { mode: 0o600, flag: 'wx', flush: true });
  if (!isDeepStrictEqual(await remote.readMetadata(key + '.json'), receipt)) {
    throw new Error('Inquiry retirement sidecar read-back failed.');
  }
  const stagedReceipt = path.join(input.coordination, '.' + input.deploymentId + '-' + recordName);
  await fs.writeFile(stagedReceipt, data, { mode: 0o600, flag: 'wx', flush: true });
  await fs.rename(stagedReceipt, path.join(input.coordination, recordName));
  const directory = await fs.open(input.coordination, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
  return verifyArchivedInquiry(input.coordination, input.remoteRoot, input);
}
