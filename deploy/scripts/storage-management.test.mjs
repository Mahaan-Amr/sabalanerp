import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { assertRetainedCheckpointPairs } from '../../scripts/deployment-storage.mjs';
import { verifyRetryRelease, ownedReferences } from './qualified-erp-retention.mjs';

test('containerd may report the same qualified index under its own repository digest', () => {
  const browser = 'erp_' + 'a'.repeat(32);
  const tag = 'sabalanerp-backend:qualified-' + browser;
  const id = 'sha256:' + 'b'.repeat(64);
  const digest = 'sabalanerp-backend@' + id;
  const check = (digests, tags = [tag]) => ownedReferences(
    { Id: id, RepoTags: tags, RepoDigests: digests }, 'backend', browser, id);
  assert.ok(check([digest]));
  assert.ok(check([]));
  assert.ok(check(['docker.io/library/' + digest], ['docker.io/library/' + tag]));
  assert.equal(check([digest, 'other@' + id]), false);
  assert.equal(check(['sabalanerp-frontend@' + id]), false);
  assert.equal(check([digest.slice(0, -1) + 'c']), false);
  assert.equal(check([digest], [tag, 'other:stable']), false);
  assert.equal(check([digest], ['other:qualified-' + browser]), false);
});

test('only an exact owner release for a never-started superseded candidate can lift the retry hold', () => {
  const identity = { manifestSha256: 'a'.repeat(64), planSha256: 'b'.repeat(64), commit: 'c'.repeat(40) };
  const receipt = { ...identity, format: 'sabalan-unused-erp-retry/v1',
    decision: 'release-never-started-retry', supersedingMain: 'd'.repeat(40) };
  const verify = (changes = {}, references = []) =>
    verifyRetryRelease({ ...receipt, ...changes }, identity, references);
  assert.doesNotThrow(() => verify());
  for (const changes of [{ decision: 'retry' }, { commit: 'e'.repeat(40) }, { manifestSha256: 'b'.repeat(64) },
    { planSha256: 'a'.repeat(64) }, { supersedingMain: identity.commit }, { supersedingMain: 'main' }]) {
    assert.throws(() => verify(changes));
  }
  assert.throws(() => verify({}, [{ entries: [{ details: { maintenanceImages: { planSha256: identity.planSha256 } } }] }]));
});

test('scheduled management requires capacity pressure, a verified backup forecast and eligible roles', () => {
  const capacity = [{ requiredBytes: 100, availableBytes: 200, shortfallBytes: 0 }];
  const common = { mode: 'forecast', sufficient: true, ok: true, capacity, requiredBytes: 100, availableBytes: 200 };
  const decision = (free, roles, remote = {}) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./storage-preflight.mjs', import.meta.url)), '--manage-plan',
  ], { encoding: 'utf8', input: [
    { format: 'sabalan-host-backup-retention-prerequisites/v1', inspected: true, sshStarted: false, mutation: false },
    { ...common, stage: 'forecast', project: 'sabalanerp', remoteRequiredBytes: 100, rootFreeBytes: free * 1024 ** 3,
      inventory: { eligibleContainers: 8, eligibleImages: 9, eligibleQualifiedRoles: roles, protectedReferences: 1, qualifiedHolds: {} } },
    { ...common, project: 'sabalanerp-backup', ...remote },
  ].map(row => JSON.stringify(row)).join('\n') });
  assert.equal(decision(25, 1).status, 0);
  assert.equal(decision(24, 1).status, 3);
  assert.equal(decision(19, 1).status, 3);
  assert.equal(decision(19, 0).status, 2);
  assert.equal(decision(19, 1, { mode: 'apply' }).status, 1);
});

test('unattended retirement requires two checkpoint pairs even when both inventories are empty', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-checkpoints-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote');
  fs.mkdirSync(remote);
  await assert.rejects(assertRetainedCheckpointPairs(root, remote, { minimum: 2 }), /PAIRS_REQUIRED/);
});

test('manager remeasures both hosts after an interrupted retirement and preserves failure', {
  skip: spawnSync('sh', ['-c', 'exit 0']).status !== 0,
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-runner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'deploy/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'storage-preflight.sh'), [
    'echo "$DEPLOYMENT_STORAGE_STAGE" >> trace',
    '[ "$DEPLOYMENT_STORAGE_STAGE" = forecast ] || exit 1',
    'echo receipts',
  ].join('\n'));
  fs.writeFileSync(path.join(scripts, 'storage-preflight.mjs'),
    "process.stdin.resume(); process.exitCode = process.argv[2] === '--manage-plan' ? 3 : 0;");
  const manager = fileURLToPath(new URL('./storage-manage.sh', import.meta.url)).replaceAll('\\', '/');
  const result = spawnSync('sh', [manager, '.', '.'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /STORAGE_RETIREMENT_FAILED/);
  assert.equal(fs.readFileSync(path.join(root, 'trace'), 'utf8'), 'forecast\nretire\nforecast\n');
});
import { dockerStorageAdapter } from '../../scripts/deployment-storage.mjs';

test('unattended storage rechecks durable ownership before every inventory and removal', async t => {
  const repository = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-owner-')));
  t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
  const [state, reports, coordination] = ['.deploy-state', 'reports', 'coordination'].map(name => {
    const dir = path.join(repository, name);
    fs.mkdirSync(dir);
    return dir;
  });
  const adapter = dockerStorageAdapter({ qualifiedRepository: repository, manageRetries: true,
    scannerCoordination: coordination, journalRoots: [reports], checkpointRoots: [], documents: [],
    assertLock() { throw new Error('docker must remain unreachable'); } });
  for (const [dir, name] of [[state, 'engine.active'], [state, 'system-recovery-backup-active.json'],
    [reports, 'active-deployment-session.json'], [reports, 'active-deployment.jsonl'],
    [coordination, 'runtime-recovery-closed.json'], [coordination, 'pending-restore.json']]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '');
    await assert.rejects(adapter.snapshot(), /STORAGE_OPERATION_ACTIVE/);
    await assert.rejects(adapter.removeImage('unused'), /STORAGE_OPERATION_ACTIVE/);
    fs.unlinkSync(file);
  }
  assert.equal(adapter.collectLegacyScanner, undefined);
});
test('host mutation entry points refuse an interrupted engine operation', t => {
  const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-owner-'));
  t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repository, '.deploy-state'));
  const check = () => spawnSync(process.execPath, [
    fileURLToPath(new URL('../../scripts/deployment-storage.mjs', import.meta.url)), '--engine-idle', repository,
  ]);
  assert.equal(check().status, 0);
  fs.writeFileSync(path.join(repository, '.deploy-state', 'engine.active'), '');
  assert.equal(check().status, 1);
});
