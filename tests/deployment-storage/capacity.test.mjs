import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { excludedCoordinationFile, checkpointSizing, deploymentCapacityRequirements, filesystemCapacities, measureDeploymentSources } from '../../scripts/deployment-capacity.mjs';

test('storage reserves use the peak of overlapping phases on each filesystem', async () => {
  const GiB = 1024 ** 3;
  const requirements = deploymentCapacityRequirements({
    sourceBytes: 4 * GiB,
    postgresBytes: 3 * GiB,
    recoveryRoot: '/recovery',
    postgresRoot: '/postgres',
    dockerRoot: '/docker',
    imageRoot: '/image-store',
    transfer: { directory: '/staging', archiveBytes: 2 * GiB, installArchiveBytes: 2 * GiB, uncompressedBytes: 5 * GiB },
  });
  const metadata = 5 * 1024 ** 2;
  assert.equal(requirements.remoteBytes, 5186173011 + metadata * 1.05);
  const filesystem = new Map([
    ['/staging', 'release'], ['/docker', 'release'], ['/image-store', 'release'],
    ['/recovery', 'checkpoint'], ['/postgres', 'checkpoint'],
  ]);
  const peaks = new Map([...new Set(filesystem.values())].map(mount => [mount, requirements.local.filter(entry => filesystem.get(entry.root) === mount)]));
  const phaseTotal = (mount, phase) => peaks.get(mount).filter(entry => entry.phase === phase)
    .reduce((sum, entry) => sum + entry.bytes, 0);
  assert.equal(phaseTotal('release', 'install'), 11 * GiB);
  assert.equal(phaseTotal('release', 'capture'), 9 * GiB);
  assert.equal(phaseTotal('checkpoint', 'capture'), 14817637173 + 3 * metadata);
  assert.equal(phaseTotal('checkpoint', 'rollback'), 15247133902 + 2 * metadata);
});

test('live capacity groups same-device paths and reports the phase with the largest combined allocation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabalan-capacity-'));
  try {
    const postgres = await fs.mkdtemp(path.join(root, 'pg-'));
    const files = await fs.mkdtemp(path.join(root, 'data-'));
    await fs.writeFile(path.join(postgres, 'pg_control'), Buffer.alloc(1000));
    await fs.writeFile(path.join(files, 'attachment'), Buffer.alloc(5000));
    const measured = await measureDeploymentSources(postgres, [files, files]);
    assert.ok(measured.postgresBytes >= 4096);
    assert.ok(measured.sourceBytes - measured.postgresBytes >= 5000);
    const future = path.join(root, 'stage-next');
    const veryLarge = 10 ** 15;
    const capacity = await filesystemCapacities([
      { phase: 'install', root, purpose: 'archive', bytes: veryLarge },
      { phase: 'install', root: future, purpose: 'layers', bytes: 7000 },
      { phase: 'capture', root, purpose: 'checkpoint', bytes: veryLarge + 3000 },
    ], { reserveBytes: 500 });
    assert.equal(capacity.length, 1);
    assert.equal(capacity[0].phase, 'install');
    assert.equal(capacity[0].requiredBytes, 1000000000007500);
    assert.equal(capacity[0].shortfallBytes, capacity[0].requiredBytes - capacity[0].availableBytes);
  } finally { await fs.rm(root, { force: true, recursive: true }); }
});

test('pinned containerd content saves persistent space while full temporary workspace remains reserved',()=>{
  const {local}=deploymentCapacityRequirements({sourceBytes:1,postgresBytes:1,recoveryRoot:'/r',postgresRoot:'/p',dockerRoot:'/d',
    transfer:{directory:'/a',archiveBytes:100,installArchiveBytes:20,uncompressedBytes:40,loadWorkspaceBytes:100}});
  assert.equal(local.find(item=>item.purpose==='dockerLoadWorkspace').bytes,100);
  assert.equal(local.find(item=>item.purpose==='candidateContent').bytes,20);
});

test('native ERP logical admission scopes safety copies and omits physical WAL only from logical working files', () => {
  const request = { mode: 'plan', repository: '/opt/sabalanerp', topology: 'erp-only',
    stage: 'maintenance', operation: 'native-erp-checkpoint' };
  assert.deepEqual(checkpointSizing(request), { logical: true, deductWal: true });
  for (const change of [{ mode: 'apply' }, { mode: 'forecast' }, { repository: '/other' },
    { topology: 'legacy-inquiry' }, { stage: 'transfer' }, { operation: 'native-backup' }]) {
    assert.deepEqual(checkpointSizing({ ...request, ...change }), { logical: false, deductWal: false });
  }
  for (const [stage, operation] of [['maintenance', 'native-build'], ['transfer', 'private-erp-transfer'],
    ['transfer', 'private-frontend-transfer']]) {
    assert.deepEqual(checkpointSizing({ ...request, stage, operation }), { logical: true, deductWal: true });
  }
  const inputs = { sourceBytes: 9000, postgresBytes: 5000, recoveryRoot: '/recovery',
    postgresRoot: '/postgres', dockerRoot: '/docker', reportRoot: '/reports' };
  const full = deploymentCapacityRequirements(inputs);
  const plan = deploymentCapacityRequirements({ ...inputs, rollbackFileBytes: 1000 });
  assert.equal(plan.remoteBytes, full.remoteBytes);
  assert.deepEqual(plan.local, full.local.map(row =>
    row.purpose === 'rollbackFileCopies' ? { ...row, bytes: 1250 } : row));
});

test('logical payload omits measured WAL twice during capture and once during rollback', () => {
  const inputs = { sourceBytes: 9000, postgresBytes: 5000, recoveryRoot: '/recovery',
    postgresRoot: '/postgres', dockerRoot: '/docker', reportRoot: '/reports', rollbackFileBytes: 1000 };
  const full = deploymentCapacityRequirements(inputs);
  const logical = deploymentCapacityRequirements({ ...inputs, logicalWalBytes: 1800 });
  assert.equal(logical.remoteBytes, full.remoteBytes);
  const omitted = { checkpointPayload: 1800, checkpointTar: 1800, decryptedTarAndPayload: 3600 };
  assert.deepEqual(logical.local, full.local.map(row => ({
    ...row, bytes: row.bytes - (omitted[row.purpose] ?? 0),
  })));
  assert.throws(() => deploymentCapacityRequirements({ ...inputs, logicalWalBytes: 5001 }));
  const filtered = deploymentCapacityRequirements({ ...inputs, logicalWalBytes: 1800, excludedFileBytes: 1000 });
  const packaged = { encryptedCheckpoint: 1000, checkpointPayload: 1000, checkpointTar: 1000,
    decryptedTarAndPayload: 2000 };
  assert.deepEqual(filtered.local, logical.local.map(row => ({
    ...row, bytes: row.bytes - (packaged[row.purpose] ?? 0),
  })));
  assert.equal(filtered.remoteBytes, logical.remoteBytes - 1050);
  assert.throws(() => deploymentCapacityRequirements({ ...inputs, excludedFileBytes: 3001 }));
});

test('only the reviewed checkpoint engine skips deployment coordination files', () => {
  const image = 'sha256:2f35cb0f631ca81e7d4c99dfde14c80aa713857506b677a819711b65a8e26b92';
  const root = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
  const name = root + '/deployment-clamav-continuation-' + 'a'.repeat(32) + '/unit/main.cvd';
  assert.equal(excludedCoordinationFile(image, name), true);
  for (const other of [name.replace('deployment-', ''), name.replace('/_data/', '/_data/shared/'),
    name.replace('deployment-clamav-continuation-', 'erp-edge-deploy-'), name.replace('sabalanerp_', 'other_')]) {
    assert.equal(excludedCoordinationFile(image, other), false);
  }
  assert.equal(excludedCoordinationFile('sha256:' + 'b'.repeat(64), name), false);
});
