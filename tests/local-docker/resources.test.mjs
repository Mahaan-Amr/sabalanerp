import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
