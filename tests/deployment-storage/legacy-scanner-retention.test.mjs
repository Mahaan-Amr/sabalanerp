import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectLegacyScanner } from '../../deploy/scripts/legacy-scanner-retention.mjs';
import { selectionBinding } from '../../backend/scripts/preserved-clamav-policy.mjs';

const image = 'sha256:' + 'b'.repeat(64);
const id = 'a'.repeat(64);
const bank = 'sabalanerp_clamav_database';
const tag = 'sabalanerp-clamav:legacy';

test('legacy scanner retirement preserves held and foreign uses and reconciles exact native removal after interruption', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async t => {
  const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-scanner-retirement-'));
  t.after(() => fs.rmSync(repository, { recursive: true, force: true }));
  const file = name => path.join(repository, name);
  const state = file('.deploy-state');
  const coordination = file('coordination');
  const report = file('report');
  for (const dir of [state, coordination, report]) fs.mkdirSync(dir, { mode: 0o700 });
  const storageRoot = file('docker');
  const mountpoint = path.join(storageRoot, 'volumes', bank, '_data');
  fs.mkdirSync(mountpoint, { recursive: true, mode: 0o700 });
  const volume = {
    Name: bank, Mountpoint: mountpoint, Driver: 'local', Scope: 'local', Options: null, CreatedAt: '2026-01-01T10:00:00Z',
    Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.volume': 'clamav_database' },
  };
  const scanner = {
    Id: id, Image: image, Created: '2026-01-01T10:00:01Z', Name: '/sabalanerp-clamav-1',
    Config: { Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': 'clamav', 'com.docker.compose.oneoff': 'False' } },
    HostConfig: {}, Mounts: [{ Type: 'volume', Name: bank, Source: mountpoint, Destination: '/var/lib/clamav', RW: true }],
    State: { Status: 'exited', Running: false, Restarting: false, Dead: false, StartedAt: '2026-01-01T10:00:02Z' },
  };
  const deploymentId = 'deploy-origin';
  const binding = selectionBinding({
    format: 'sabalan-preserved-clamav/v1', containerId: id, image, startedAt: scanner.State.StartedAt,
    hostPid: 12, stableConfigurationSha256: 'c'.repeat(64), initialIdentitySha256: 'd'.repeat(64),
    initialHealthSha256: 'e'.repeat(64),
  }, 'f'.repeat(64));
  const options = { repository, coordination, storageRoot, checkpointRoots: [], assertLock: async () => {} };
  const journals = [{ root: report, entries: [
    { deploymentId, phase: 'PREFLIGHT', event: 'deployment-prepared', details: { preservedClamav: binding } },
    { deploymentId, phase: 'COMPLETED', event: 'deployment-finished', hash: '8'.repeat(64) },
  ] }];
  const preserved = path.join(report, 'preserved-clamav-' + deploymentId + '.json');
  const foreign = {
    Id: 'f'.repeat(64), Image: 'sha256:' + 'e'.repeat(64), State: { Status: 'exited' },
    Mounts: [{ Type: 'volume', Name: bank, Source: mountpoint, Destination: '/existing-data' }],
    Config: { Labels: { 'com.docker.compose.project': 'foreign' } },
  };
  let currentBank = volume;
  let native = { Id: image, RepoTags: [tag], RepoDigests: [], Config: { Labels: {} } };
  let containers = [scanner];
  let interrupted = false;
  let boundary = true;
  let protectedImages = [];
  const actions = [];
  const collect = () => collectLegacyScanner({
    ...options,
    snapshot: async () => ({ nativeContainers: containers, nativeImages: native ? [native] : [],
      journals, qualified: { scannerFreeBoundary: boundary }, protectedImages }),
    readBank: async () => currentBank,
    remove: async (kind, identity) => {
      actions.push([kind, identity]);
      if (kind === 'container') {
        containers = containers.filter(row => row.Id !== identity);
        if (interrupted) throw new Error('injected loss of native acknowledgement');
      } else if (kind === 'volume') currentBank = null;
      else native = null;
    },
  });
  assert.equal((await collect()).held[0].reason, 'legacy-scanner-origin-or-ownership-unproven');
  assert.deepEqual(actions, []);
  fs.writeFileSync(preserved, JSON.stringify(binding), { mode: 0o600 });
  boundary = false;
  assert.equal((await collect()).held[0].reason, 'scanner-free-rollback-boundary-or-operation-unproven');
  boundary = true;
  protectedImages = [image];
  assert.equal((await collect()).held[0].reason, 'scanner-image-or-bank-referenced');
  protectedImages = [];
  containers.push(foreign);
  assert.equal((await collect()).held[0].reason, 'scanner-image-or-bank-referenced');
  containers.pop();
  native.RepoTags.push('another-project/scanner:hold');
  assert.equal((await collect()).held[0].reason, 'native-scanner-bank-birth-or-image-reference-changed');
  native.RepoTags.pop();
  currentBank = { ...volume, CreatedAt: '2026-01-01T09:30:00Z' };
  assert.equal((await collect()).held[0].reason, 'native-scanner-bank-birth-or-image-reference-changed');
  currentBank = volume;
  assert.deepEqual(actions, []);
  interrupted = true;
  await assert.rejects(collect(), /injected loss/);
  const retry = await collect();
  assert.deepEqual(retry.removed.map(item => item.kind), ['container', 'volume', 'image']);
  assert.deepEqual(actions, [['container', id], ['volume', bank], ['image', tag]]);
  const receipt = file('.deploy-state/clamav-retirement-' + id + '-container-complete.json');
  assert.equal(JSON.parse(fs.readFileSync(receipt, 'utf8')).reconciled, true);
  assert.deepEqual((await collect()).removed, []);
});
