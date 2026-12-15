import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./storage-preflight.mjs', import.meta.url));
function invoke(args, receipt) {
  return spawnSync(process.execPath, [cli, ...args], { input: JSON.stringify(receipt), encoding: 'utf8' });
}

test('backup admission requires a matching, sufficient remeasurement, forecast can warn', () => {
  const args = ['--verify-backup', 'production', 'apply', '500'];
  const enough = { ok: true, mode: 'apply', project: 'sabalanerp-backup', requiredBytes: 500,
    availableBytes: 600, sufficient: true, capacity: [{ requiredBytes: 500, availableBytes: 600, shortfallBytes: 0 }] };
  const pass = invoke(args, enough);
  assert.equal(pass.status, 0, pass.stderr);
  for (const change of [{ project: 'sabalanerp-qa-backup' }, { requiredBytes: 0 }, { mode: 'forecast' },
    { availableBytes: 499 }, { capacity: [] }, { sufficient: false }, { ok: false }]) {
    assert.match(invoke(args, { ...enough, ...change }).stderr, /STORAGE_BACKUP_RECEIPT_INVALID/);
  }
  const short = { ...enough, mode: 'forecast', sufficient: false, availableBytes: 450,
    capacity: [{ requiredBytes: 500, availableBytes: 450, shortfallBytes: 50 }] };
  const warning = invoke(['--verify-backup', 'production', 'forecast', '500'], short);
  assert.equal(warning.status, 0, warning.stderr);
  assert.equal(JSON.parse(warning.stdout).warning, 'STORAGE_NEXT_RELEASE_CAPACITY');
});

test('Engine status flags the incident version and disabled live restore without changing the daemon', () => {
  const probe = (version, liveRestore) => invoke(['--engine-status'], { version, liveRestore });
  const incident = probe('29.2.1', false);
  assert.equal(incident.status, 0, incident.stderr);
  assert.deepEqual(JSON.parse(incident.stdout).warnings,
    ['STORAGE_ENGINE_29_2_1_INCIDENT', 'STORAGE_LIVE_RESTORE_DISABLED']);
  assert.deepEqual(JSON.parse(probe('29.2.2', true).stdout).warnings, []);
  assert.match(probe('29.2.1', 'true').stderr, /STORAGE_ENGINE_STATUS_INVALID/);
});

test('cleanup reports remaining protected allocations separately from measured free space', async () => {
  const { executeStorageCleanup } = await import('../../scripts/deployment-storage.mjs');
  const id = 'sha256:' + 'a'.repeat(64);
  const old = 'sha256:' + 'b'.repeat(64);
  const project = 'sabalanerp';
  let removed = false;
  const report = await executeStorageCleanup({
    snapshot: async () => ({
      project, evidenceComplete: true, protectedContainers: [], containers: [], protectedImages: [id],
      images: (removed ? [id] : [id, old]).map(id => ({ id, project, createdAt: '2020-01-01' })),
      nativeImages: [{ Id: id, Size: 900 }],
    }),
    availableBytes: async () => removed ? 550 : 500,
    record: async () => {},
    removeImage: async image => { assert.equal(image, old); removed = true; },
  });
  assert.equal(report.observedReclaimedBytes, 50);
  assert.deepEqual(report.protectedAllocations, [{ image: id, logicalBytes: 900, reason: 'protected-reference' }]);
});
