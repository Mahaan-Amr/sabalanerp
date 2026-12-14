import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { verifyArchivedInquiry } from '../inquiryRetirementArchive';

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

