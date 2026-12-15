import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obsoleteImages, buildFingerprint, canReuse } from '../../scripts/lib/local-resources.mjs';

const image = (n, service = 'backend', labels = {}) => ({
  Id: 'sha256:' + String(n).padStart(64, '0'),
  Created: new Date(n * 1000).toISOString(),
  RepoTags: [], RepoDigests: [],
  Config: { Labels: {
    'com.docker.compose.project': 'sabalanerp-local',
    'com.docker.compose.service': service,
    'io.sabalanerp.local.build': 'sabalanerp-local',
    'io.sabalanerp.local.inputs': 'a'.repeat(64),
    ...labels,
  } },
});

test('keeps references, a fallback per service, unknown and protected builds', () => {
  const inventory = [
    image(10), image(9), image(8), image(7, 'frontend'), image(6, 'frontend'),
    image(5, 'backend', { 'io.sabalanerp.local.protect': '' }),
    image(4, 'backend', { 'com.docker.compose.project': 'different' }),
    image(3, 'backend', { 'io.sabalanerp.local.inputs': 'unknown' }),
    { ...image(2), RepoTags: ['other:latest'] },
    { ...image(1), RepoDigests: ['other@sha256:abc'] },
  ];
  assert.deepEqual(obsoleteImages(inventory, [image(10).Id]), [image(8).Id, image(6).Id]);
});

test('only reuses the complete matching pair and catches dirty file changes and mode switches', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'local-build-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(join(cwd, '.dockerignore'), '');
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch\nCOPY src.js ./\n');
  const source = join(cwd, 'src.js');
  writeFileSync(source, 'old');
  const builds = [{ dockerfile: 'Dockerfile', target: 'dev' }];
  const hash = buildFingerprint(cwd, builds);
  const pair = ['backend', 'frontend'].map((service, i) => ({
    ...image(i, service, { 'io.sabalanerp.local.inputs': hash }),
    RepoTags: ['sabalanerp-local-' + service + ':latest'],
  }));
  assert.equal(canReuse(pair, hash), true);
  assert.equal(canReuse(pair.slice(1), hash), false);
  assert.equal(canReuse(pair, buildFingerprint(cwd, [{ dockerfile: 'Dockerfile' }])), false);
  writeFileSync(source, 'new');
  assert.equal(canReuse(pair, buildFingerprint(cwd, builds)), false);
});

test('holds images with unknown ownership metadata and attested or browser builds', () => {
  const inventory = [
    image(10),
    image(9, 'backend', { 'io.example.saved': 'archive' }),
    image(8, 'backend', { 'io.sabalan.browser.build-id': 'build-8' }),
    image(7, 'frontend', { 'io.sabalan.performance.source-commit': 'abc' }),
    image(6, 'frontend'),
    image(5, 'backend', { 'io.sabalanerp.local.build': 'other' }),
    image(4, 'inquiry'),
    { ...image(3), RepoTags: undefined },
  ];
  assert.deepEqual(obsoleteImages(inventory, []), []);
});

test('both local modes fingerprint the partner package and Watch rebuilds its consumers', () => {
  const watch = readFileSync('docker-compose.dev.yml', 'utf8');
  for (const service of ['backend', 'frontend']) {
    const hashes = ['', '.dev'].map(ext => {
      const dockerfile = service + '/Dockerfile' + ext;
      const source = readFileSync(dockerfile, 'utf8');
      assert.match(source, /COPY packages\/partner-sales-contracts\/src /);
      assert.match(source, /cd \/packages\/partner-sales-contracts [\\]\s+&& npm ci [^\n]+\s+&& npm run build/);
      return buildFingerprint('.', [{ dockerfile }]);
    });
    assert.notEqual(hashes[0], hashes[1]);
    const rules = watch.split('  ' + service + ':')[1].split(/\n  \w/)[0];
    assert.match(rules, /action: rebuild\s+path: .\/packages\/partner-sales-contracts\b/);
  }
});

test('development startup discards Watch writes only in application containers', async () => {
  const { managedUpSteps } = await import('../../scripts/lib/local-resources.mjs');
  for (const reuse of [true, false]) {
    const build = reuse ? '--no-build' : '--build';
    assert.deepEqual(managedUpSteps(['-d'], reuse, true), [
      ['--no-recreate', '--wait', 'postgres', 'redis'],
      [build, '-d', '--no-deps', '--force-recreate', 'backend', 'frontend'],
    ]);
    assert.deepEqual(managedUpSteps(['-d', '--wait'], reuse, false), [[build, '-d', '--wait']]);
  }
});

test('Watch rebuilds override inherited hashes and retire under the same ownership protections', async () => {
  const { watchEnvironment } = await import('../../scripts/lib/local-resources.mjs');
  const hash = 'a'.repeat(64);
  const marker = watchEnvironment({ SABALAN_LOCAL_INPUTS: hash }).SABALAN_LOCAL_INPUTS;
  assert.equal(marker, 'watch-rebuild');
  const watched = n => image(n, 'backend', { 'io.sabalanerp.local.inputs': marker });
  const pair = [watched(7), image(6, 'frontend')].map(entry => ({
    ...entry, RepoTags: ['sabalanerp-local-' + entry.Config.Labels['com.docker.compose.service'] + ':latest'],
  }));
  assert.equal(canReuse(pair, hash), false);
  assert.deepEqual(obsoleteImages([
    ...pair, watched(5), watched(4), watched(3), image(2), image(1),
  ], [watched(4).Id]), [watched(3).Id, image(1).Id]);
});
