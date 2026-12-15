import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { encryptRecoveryArchive, sha256File } from '../recoveryCrypto';
import { installRestoredInquiryRetirement, prepareInquiryRetirementRestore, verifyArchivedInquiry, verifyIndependentInquiryArchive } from '../inquiryRetirementArchive';

test('publication requires an independently read-back Inquiry archive tied to the final legacy checkpoint', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'inquiry-retirement-gate-'));
  try {
    const coordinate = path.join(work, 'coordination');
    const backupRoot = path.join(work, 'independent-backup');
    const archiveRoot = path.join(backupRoot, 'inquiry-retirement');
    await fs.mkdir(coordinate);
    await fs.mkdir(archiveRoot, { recursive: true });
    const archive = path.join(archiveRoot, 'deploy-test-retirement.sqlite.encrypted');
    await fs.writeFile(archive, 'verified archive bytes');
    const stat = await fs.stat(archive);
    const receipt = {
      format: 'sabalan-retired-inquiry-archive/v1', deploymentId: 'deploy-test-retirement',
      archiveSha256: 'a'.repeat(64), plaintextSqliteSha256: 'b'.repeat(64),
      rollbackCheckpointSha256: 'c'.repeat(64),
      remoteFingerprint: { size: stat.size, mtimeMs: stat.mtimeMs },
    };
    await fs.writeFile(path.join(coordinate, 'inquiry-retirement.json'), JSON.stringify(receipt));
    await fs.writeFile(archive + '.json', JSON.stringify(receipt));

    assert.deepEqual(await verifyArchivedInquiry(coordinate, backupRoot, receipt), receipt);
    await assert.rejects(verifyArchivedInquiry(coordinate, backupRoot, { ...receipt, rollbackCheckpointSha256: 'd'.repeat(64) }), /another checkpoint/);
    await fs.appendFile(archive, 'tampered');
    await assert.rejects(verifyArchivedInquiry(coordinate, backupRoot, receipt), /fingerprint changed/);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('native verification reaches ciphertext integrity with an SSHFS timestamp', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inquiry-native-verification-'));
  try {
    const directory = path.join(root, 'inquiry-retirement');
    await fs.mkdir(directory);
    const archive = path.join(directory, 'deploy-test-retirement.sqlite.encrypted');
    const plaintext = path.join(root, 'plaintext');
    await fs.writeFile(plaintext, 'archive payload');
    await encryptRecoveryArchive(plaintext, archive, 'test-remote-key');
    const native = await fs.stat(archive);
    const receipt = {
      format: 'sabalan-retired-inquiry-archive/v1', deploymentId: 'deploy-test-retirement',
      archiveSha256: 'a'.repeat(64), plaintextSqliteSha256: 'b'.repeat(64),
      rollbackCheckpointSha256: 'c'.repeat(64),
      remoteFingerprint: { size: native.size, mtimeMs: Math.floor(native.mtimeMs / 1000) * 1000 - 1000 },
    };
    await fs.writeFile(archive + '.json', JSON.stringify(receipt));

    await assert.rejects(verifyIndependentInquiryArchive(root, receipt, 'test-remote-key'), /checksum/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('native verification decrypts and checks the independent SQLite database', {
  skip: spawnSync('sqlite3', ['--version']).status !== 0,
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inquiry-native-verification-complete-'));
  try {
    const retired = path.join(root, 'inquiry-retirement');
    await fs.mkdir(retired);
    const archive = path.join(retired, 'deploy-retirement.sqlite.encrypted');
    const plaintext = path.join(root, 'inquiry.sqlite');
    execFileSync('sqlite3', [plaintext, 'CREATE TABLE inquiry(id INTEGER PRIMARY KEY); INSERT INTO inquiry VALUES (1);']);
    await encryptRecoveryArchive(plaintext, archive, 'test-remote-key');
    const modified = 1_767_225_600.125;
    await fs.utimes(archive, modified, modified);
    const receipt = {
      format: 'sabalan-retired-inquiry-archive/v1', deploymentId: 'deploy-retirement',
      archiveSha256: await sha256File(archive), plaintextSqliteSha256: await sha256File(plaintext),
      rollbackCheckpointSha256: 'c'.repeat(64),
      remoteFingerprint: { size: (await fs.stat(archive)).size, mtimeMs: Math.floor(modified) * 1000 },
    };
    await fs.writeFile(archive + '.json', JSON.stringify(receipt));
    assert.deepEqual(await verifyIndependentInquiryArchive(root, receipt, 'test-remote-key'), {
      archiveSha256: receipt.archiveSha256, plaintextSqliteSha256: receipt.plaintextSqliteSha256,
    });
    const tampered = { ...receipt, plaintextSqliteSha256: 'd'.repeat(64) };
    await fs.writeFile(archive + '.json', JSON.stringify(tampered));
    await assert.rejects(verifyIndependentInquiryArchive(root, tampered, 'test-remote-key'), /did not match/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('protected ERP restore can recover an authenticated receipt into fresh coordination', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inquiry-restore-coordination-'));
  try {
    const coordinate = path.join(root, 'coordination');
    const retired = path.join(root, 'inquiry-retirement');
    await fs.mkdir(coordinate);
    await fs.mkdir(retired);
    const archive = path.join(retired, 'deploy-retirement.sqlite.encrypted');
    const saved = path.join(coordinate, 'inquiry-retirement.json');
    await fs.writeFile(archive, 'verified archive bytes');
    const stat = await fs.stat(archive);
    const receipt = {
      format: 'sabalan-retired-inquiry-archive/v1', deploymentId: 'deploy-retirement',
      archiveSha256: await sha256File(archive), plaintextSqliteSha256: 'b'.repeat(64),
      rollbackCheckpointSha256: 'c'.repeat(64),
      remoteFingerprint: { size: stat.size, mtimeMs: stat.mtimeMs },
    };
    await fs.writeFile(archive + '.json', JSON.stringify(receipt));

    assert.equal(await prepareInquiryRetirementRestore(coordinate, root, undefined), undefined);
    const prepared = await prepareInquiryRetirementRestore(coordinate, root, receipt);
    assert.deepEqual(prepared, receipt);
    await assert.rejects(fs.stat(saved), { code: 'ENOENT' });
    await fs.writeFile(archive, 'damaged ciphertext!!!!');
    await assert.rejects(installRestoredInquiryRetirement(coordinate, root, prepared), /checksum/);
    await assert.rejects(fs.stat(saved), { code: 'ENOENT' });
    await fs.writeFile(archive, 'verified archive bytes');
    await installRestoredInquiryRetirement(coordinate, root, prepared);
    await installRestoredInquiryRetirement(coordinate, root, prepared);
    assert.deepEqual(JSON.parse(await fs.readFile(saved, 'utf8')), receipt);

    const conflict = { ...receipt, rollbackCheckpointSha256: 'd'.repeat(64) };
    await fs.writeFile(saved, JSON.stringify(conflict));
    await assert.rejects(installRestoredInquiryRetirement(coordinate, root, prepared), /conflicts/);
    assert.deepEqual(JSON.parse(await fs.readFile(saved, 'utf8')), conflict);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
