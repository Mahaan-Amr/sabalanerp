import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyDrillImage } from '../../deploy/scripts/independent-drill-image.mjs';

const image = 'sha256:' + 'a'.repeat(64);
const commit = 'b'.repeat(40);
const sourceHash = 'c'.repeat(64);
const args = ['--compatibility', image, commit, sourceHash];
const labels = {
  'io.sabalan.performance.source-commit': commit,
  'io.sabalan.performance.source-hash': sourceHash,
  'io.sabalan.release.application-topology': 'erp-only',
};
const installed = { Id: image, Os: 'linux', Architecture: 'amd64', Config: { Labels: labels } };
const capabilities = {
  format: 'sabalan-independent-drill-capabilities/v1',
  checkpointFormats: [1, 2],
  retiredInquiryIntegrity: true,
  protectedCatalogPortability: true,
};

test('probe the verified installed worker without network, mounts, restore arguments or host secrets', () => {
  const commands = [];
  const result = verifyDrillImage(args, command => {
    commands.push(command);
    return JSON.stringify(command[0] === 'image' ? [installed] : capabilities);
  });
  assert.deepEqual(commands[0], ['image', 'inspect', image]);
  assert.equal(commands.length, 2);
  const run = commands[1];
  for (const flag of ['--network=none', '--pull=never', '--read-only', '--env=NODE_ENV=test']) assert.ok(run.includes(flag));
  assert.deepEqual(run.slice(-4), ['--entrypoint=/usr/local/bin/node', image, '/app/dist/scripts/deployment-recovery-drill.js', '--compatibility']);
  assert.ok(!run.some(arg => /^(--mount|--volume|-v|--env-file)/.test(arg)));
  assert.deepEqual(result, { image, commit, sourceHash, capabilities, restorePerformed: false });
});

test('reject mutable references, unexpected commands and malformed pins before contacting Docker', () => {
  for (const invalid of [[], ['--restore', ...args.slice(1)], [...args, '--privileged'],
    ['--compatibility', 'backend:latest', commit, sourceHash], ['--compatibility', image, 'main', sourceHash],
    ['--compatibility', image, commit, 'unattested']]) {
    let calls = 0;
    assert.throws(() => verifyDrillImage(invalid, () => { calls++; }), /DRILL_IMAGE_ARGUMENTS/);
    assert.equal(calls, 0);
  }
});

test('refuse a different installed execution identity, platform or source before running the worker', () => {
  for (const mismatch of [{ Id: 'sha256:' + 'f'.repeat(64) }, { Os: 'windows' }, { Architecture: 'arm64' },
    ...Object.keys(labels).map(key => ({ Config: { Labels: { ...labels, [key]: 'old' } } }))]) {
    const commands = [];
    assert.throws(() => verifyDrillImage(args, command => {
      commands.push(command[0]);
      return JSON.stringify([{ ...installed, ...mismatch }]);
    }), /DRILL_IMAGE_MISMATCH/);
    assert.deepEqual(commands, ['image']);
  }
});

test('refuse legacy and incomplete capability responses and propagate worker failures', () => {
  for (const mismatch of [{ format: 'old' }, { checkpointFormats: [2] },
    { retiredInquiryIntegrity: false }, { protectedCatalogPortability: undefined }]) {
    assert.throws(() => verifyDrillImage(args, ([command]) =>
      JSON.stringify(command === 'image' ? [installed] : { ...capabilities, ...mismatch })), /DRILL_CAPABILITIES/);
  }
  assert.throws(() => verifyDrillImage(args, ([command]) => {
    if (command === 'image') return JSON.stringify([installed]);
    throw new Error('sqlite3 unavailable');
  }), /sqlite3 unavailable/);
});

test('verify the staged backend archive against the independent release pin before import', t => {
  const directory = mkdtempSync(join(tmpdir(), 'independent-drill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../../deploy/scripts/independent-drill-image.mjs', import.meta.url));
  const sha = data => createHash('sha256').update(data).digest('hex');
  const archive = 'pinned backend archive';
  const graph = { archiveSha256: sha(archive), archiveBytes: archive.length, config: image, index: 'sha256:' + 'd'.repeat(64) };
  const manifest = JSON.stringify({ format: 'sabalan-qualified-erp-artifacts/v1', commit, sourceHash,
    images: { backend: { archiveGraph: graph } } });
  writeFileSync(join(directory, 'release.json'), manifest);
  writeFileSync(join(directory, 'backend.tar'), archive);
  const check = () => execFileSync(process.execPath, [cli, '--verify-archive', sha(manifest)],
    { cwd: directory, stdio: 'pipe', encoding: 'utf8' });
  assert.deepEqual(JSON.parse(check()), { commit, sourceHash, archiveGraph: graph });
  writeFileSync(join(directory, 'backend.tar'), archive.toUpperCase());
  assert.throws(check, /DRILL_ARCHIVE_CHANGED/);
  writeFileSync(join(directory, 'release.json'), manifest + ' ');
  assert.throws(check, /DRILL_MANIFEST_CHANGED/);
});
