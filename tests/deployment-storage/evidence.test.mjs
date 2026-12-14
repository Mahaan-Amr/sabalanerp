import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readStorageProtection } from '../../scripts/deployment-storage.mjs';

test('checkpoint evidence preserves images and refuses corrupt metadata', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabalan-storage-'));
  try {
    const id = `sha256:${'a'.repeat(64)}`;
    await fs.writeFile(path.join(root, 'old.sabrec.json'), JSON.stringify({ rollbackReleaseSet: { backend: id } }));
    assert.deepEqual(await readStorageProtection([root]), [id]);
    await fs.writeFile(path.join(root, 'unknown.sabrec.json'), '{}');
    await assert.rejects(readStorageProtection([root]), /EVIDENCE_INVALID/);
    await fs.unlink(path.join(root, 'unknown.sabrec.json'));
    await fs.writeFile(path.join(root, 'broken.sabrec.json'), '{');
    await assert.rejects(readStorageProtection([root]));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('a missing configured recovery inventory never means no protected images', async () => {
  await assert.rejects(readStorageProtection([path.join(os.tmpdir(), 'sabalan-storage-nonexistent', 'missing')]));
});

test('retained checkpoints require both copies and sidecars before deployment', async () => {
  const { assertRetainedCheckpointPairs } = await import('../../scripts/deployment-storage.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabalan-retained-storage-'));
  const local = path.join(root, 'packages');
  const remote = path.join(root, 'remote');
  const add = async (label, day) => {
    const id = 'deploy-' + label;
    const releaseId = label;
    const archive = path.join(local, id + '.sabrec');
    const remoteFile = path.join(remote, releaseId, id + '.sabrec');
    const content = Buffer.from(label);
    const metadata = {
      id, releaseId, deploymentId: id, createdAt: `2026-11-${day}T00:00:00.000Z`,
      checksum: 'a'.repeat(64), size: content.length, manifest: { packageType: 'COMPLETE' },
      localVerified: true, remoteVerified: true, restoreVerified: true,
      archivePath: '/app/storage/recovery/packages/' + id + '.sabrec',
      metadataPath: '/app/storage/recovery/packages/' + id + '.sabrec.json',
      remotePath: '/app/deployment-remote/' + releaseId + '/' + id + '.sabrec',
    };
    await fs.mkdir(path.dirname(remoteFile), { recursive: true });
    await fs.writeFile(archive, content);
    await fs.writeFile(archive + '.json', JSON.stringify(metadata));
    await fs.writeFile(remoteFile, content);
    await fs.writeFile(remoteFile + '.json', JSON.stringify(metadata));
    return { archive, remoteFile, metadata };
  };
  try {
    await Promise.all([fs.mkdir(local), fs.mkdir(remote)]);
    const old = await add('old', '10');
    const earlier = await add('earlier', '11');
    const latest = await add('latest', '12');
    await fs.writeFile(path.join(local, 'retention-audit.jsonl'), JSON.stringify({
      event: 'RETENTION_INTENT', id: old.metadata.id, checksum: old.metadata.checksum,
    }) + '\n');
    await fs.unlink(old.archive);
    await fs.unlink(old.remoteFile);
    await fs.writeFile(path.join(local, 'unrelated-manual-drill.sabrec'), 'other recovery');
    await assertRetainedCheckpointPairs(local, remote);

    await fs.unlink(latest.archive);
    await assert.rejects(assertRetainedCheckpointPairs(local, remote), /STORAGE_RETAINED_CHECKPOINT_ARCHIVE_MISSING/);
    await fs.writeFile(latest.archive, 'latest');

    // Losing both local files cannot turn a required independent point invisible.
    await fs.unlink(latest.archive);
    await fs.unlink(latest.archive + '.json');
    await assert.rejects(assertRetainedCheckpointPairs(local, remote), /STORAGE_RETAINED_CHECKPOINT_SIDECAR_MISSING/);
    await fs.writeFile(latest.archive, 'latest');
    await fs.writeFile(latest.archive + '.json', JSON.stringify(latest.metadata));

    await fs.unlink(earlier.remoteFile + '.json');
    await assert.rejects(assertRetainedCheckpointPairs(local, remote), /STORAGE_RETAINED_CHECKPOINT_SIDECAR_MISSING/);
    await fs.writeFile(earlier.remoteFile + '.json', JSON.stringify({ ...earlier.metadata, size: 1 }));
    await assert.rejects(assertRetainedCheckpointPairs(local, remote), /STORAGE_RETAINED_CHECKPOINT_IDENTITY_CHANGED/);
  } finally { await fs.rm(root, { force: true, recursive: true }); }
});
