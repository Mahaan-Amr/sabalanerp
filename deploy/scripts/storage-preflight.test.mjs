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

test('forecast counts eligible objects and retention holds without exposing inventory or crediting space', async () => {
  const { forecastInventory } = await import('./storage-preflight.mjs');
  const project = 'sabalanerp';
  const id = 'sha256:' + 'a'.repeat(64);
  const old = 'sha256:' + 'b'.repeat(64);
  const inventory = {
    project, evidenceComplete: true, protectedContainers: [], containers: [], protectedImages: [id],
    images: [id, old].map(id => ({ id, project, createdAt: '2020-01-01' })),
    qualified: { eligible: [{ role: 'frontend', release: { directory: '/private' } }],
      held: [{ reason: 'referenced' }, { reason: 'referenced' }] },
  };
  assert.deepEqual(forecastInventory(inventory), {
    eligibleContainers: 0, eligibleImages: 1, eligibleQualifiedRoles: 1,
    protectedReferences: 1, qualifiedHolds: { referenced: 2 },
  });
  assert.throws(() => forecastInventory({ ...inventory, evidenceComplete: false }), /EVIDENCE_INCOMPLETE/);
});

test('scheduled forecast alerts on either shortage and rejects missing or mismatched evidence', () => {
  const inspected = { format: 'sabalan-host-backup-retention-prerequisites/v1', inspected: true, sshStarted: false, mutation: false };
  function receipt(project, availableBytes) {
    return { project, mode: 'forecast', ok: true, requiredBytes: 500, availableBytes, sufficient: availableBytes >= 500,
      capacity: [{ requiredBytes: 500, availableBytes, shortfallBytes: Math.max(0, 500 - availableBytes), root: '/private' }] };
  }
  const GiB = 1024 ** 3;
  const local = { rootFreeBytes: 25 * GiB, ...receipt('sabalanerp', 600), remoteRequiredBytes: 500, stage: 'forecast',
    inventory: { eligibleContainers: 0, eligibleImages: 1, eligibleQualifiedRoles: 0, protectedReferences: 2,
      qualifiedHolds: {}, archive: '/private' } };
  const remote = receipt('sabalanerp-backup', 600);
  const watch = (...rows) => spawnSync(process.execPath, [cli, '--watch'], {
    input: rows.map(row => JSON.stringify(row)).join('\n'), encoding: 'utf8',
  });
  const healthy = watch(inspected, local, remote);
  assert.equal(healthy.status, 0, healthy.stderr);
  assert.equal(JSON.parse(healthy.stdout).headroom.toGoalBytes, 0);
  const low = watch(inspected, { ...local, rootFreeBytes: 19 * GiB }, remote);
  assert.equal(low.status, 2);
  assert.equal(JSON.parse(low.stdout).event, 'STORAGE_BELOW_FREE_SPACE_FLOOR');
  assert.equal(JSON.parse(low.stdout).headroom.toFloorBytes, GiB);
  const borderline = watch(inspected, { ...local, rootFreeBytes: 20 * GiB }, remote);
  assert.equal(borderline.status, 0);
  assert.equal(JSON.parse(borderline.stdout).headroom.toGoalBytes, 5 * GiB);
  assert.equal(watch(inspected, { ...local, rootFreeBytes: undefined }, remote).status, 1);
  assert.doesNotMatch(healthy.stdout, /private/);
  assert.equal(JSON.parse(healthy.stdout).inventory.eligibleImages, 1);
  for (const result of [watch(inspected, { ...local, ...receipt('sabalanerp', 300) }, remote),
    watch(inspected, local, receipt('sabalanerp-backup', 300))]) {
    assert.equal(result.status, 2);
    assert.match(result.stdout, /STORAGE_NEXT_RELEASE_CAPACITY/);
    assert.match(result.stdout, /"shortfallBytes":200/);
  }
  for (const result of [watch(inspected, local), watch(inspected, { ...local, remoteRequiredBytes: 501 }, remote),
    watch(inspected, { ...local, inventory: undefined }, remote), watch(inspected, local, { ...remote, mode: 'apply' })]) {
    assert.equal(result.status, 1);
  }
});

test('storage timer runs only the locked forecast from a pinned, protected operations tree', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = file => readFile(new URL(file, import.meta.url), 'utf8');
  const unit = await read('../systemd/sabalanerp-storage-watch@.service');
  assert.match(unit, /^ExecStart=\/usr\/bin\/env -i .*\/bin\/sh \/usr\/local\/lib\/sabalanerp-storage-watch.sh %i$/m);
  assert.match(unit, /^ProtectSystem=strict$/m);
  assert.match(await read('../systemd/sabalanerp-storage-watch@.timer'), /^OnCalendar=daily$/m);
  const script = await read('./storage-watch.sh');
  assert.match(script, /-perm \/022/);
  assert.match(script, /exec 9<.*deployment.lock[\s\S]+flock -n[\s\S]+DEPLOYMENT_STORAGE_STAGE=forecast[\s\S]+storage-preflight.sh[\s\S]+--watch/);
  assert.doesNotMatch(script, /\b(apply|retire|prune)\b/);
});

test('native retirement rejects direct preflight, other stages and substitute checkpoint roots', async () => {
  const { nativeRetirementAuthority } = await import('./storage-preflight.mjs');
  const context = {
    stage: 'retire', mode: 'apply', repository: '/opt/sabalanerp', manageRetries: true, watch: '1',
    roots: ['/var/lib/docker/volumes/sabalanerp_backend_recovery/_data/packages', '/mnt/sabalanerp-independent-recovery'],
    source: 'sabalan-backup@backup:/checkpoints',
  };
  assert.equal(typeof nativeRetirementAuthority(context), 'function');
  for (const change of [{ stage: 'maintenance' }, { stage: 'transfer' }, { manageRetries: false },
    { watch: undefined }, { roots: context.roots.slice().reverse() }, { source: 'other' }, { repository: '/tmp' }]) {
    assert.throws(() => nativeRetirementAuthority({ ...context, ...change }), /MUTATION_NOT_ADMITTED/);
  }
});

test('storage services allow only the nginx PID file and manager state under strict protection', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const [mode, allowed] of [
    ['watch', ['/run/nginx.pid']],
    ['manage', ['/opt/sabalanerp/.deploy-state', '/run/nginx.pid']],
  ]) {
    const unit = await readFile(new URL(`../systemd/sabalanerp-storage-${mode}@.service`, import.meta.url), 'utf8');
    assert.deepEqual(unit.match(/^ProtectSystem=.*$/gm), ['ProtectSystem=strict'], mode);
    const paths = [...unit.matchAll(/^ReadWritePaths=(.*)$/gm)].flatMap(match => match[1].trim().split(/\s+/));
    assert.deepEqual(paths.sort(), allowed, mode);
  }
});
