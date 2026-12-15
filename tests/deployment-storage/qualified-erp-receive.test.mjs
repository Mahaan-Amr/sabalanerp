
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const image = value => 'sha256:' + sha(value);

test('the qualified receiver reclaims its interrupted private transfer before reserving exact sidecar bytes', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-qualified-receiver-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'repo');
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  for (const name of [
    'deploy/scripts/protected-erp-target.mjs', 'deploy/scripts/release-compose-file.sh',
    'deploy/scripts/qualified-erp-artifacts.mjs', 'deploy/scripts/qualified-erp-artifact-host.sh',
    'deploy/scripts/maintenance-image-selection.mjs', 'deploy/scripts/prebuilt-release-plan.mjs',
    'deploy/scripts/preserved-clamav.mjs', 'deploy/scripts/production-image-execution-binding.mjs',
    'backend/scripts/maintenance-image-binding.mjs', 'backend/scripts/preserved-clamav-policy.mjs',
    'scripts/performance-source-identity.mjs',
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.copyFileSync(fileURLToPath(new URL('../../' + name, import.meta.url)), path.join(root, name));
    fs.chmodSync(path.join(root, name), 0o644);
  }
  fs.writeFileSync(path.join(root, 'deploy/scripts/deploy.sh'), '#!/bin/sh\nexit 99\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '/.deploy-state/\n');
  fs.writeFileSync(path.join(root, 'deploy/scripts/storage-preflight.sh'), [
    'set -eu',
    'test "$DEPLOYMENT_STORAGE_STAGE" = transfer',
    'test ! -e "$TEST_PARTIAL"',
    'cat "$DEPLOYMENT_STORAGE_TRANSFER_PLAN" > "$TEST_RESERVE"',
    'exit 73',
  ].join('\n'));
  const invoke = (binary, args) => spawnSync(binary, args, { cwd: root, encoding: 'utf8' });
  const result = (binary, args) => {
    const run = invoke(binary, args);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  result('git', ['init', '-q']);
  result('git', ['add', '.']);
  result('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture']);
  const operations = JSON.parse(result(process.execPath, ['--input-type=module', '-e',
    "import {operations} from './deploy/scripts/maintenance-image-selection.mjs'; console.log(JSON.stringify(operations(process.cwd())))"]));
  const sourceHash = result(process.execPath, ['--input-type=module', '-e',
    "import {performanceSourceHash} from './scripts/performance-source-identity.mjs'; console.log(await performanceSourceHash())"]);
  const archive = Buffer.alloc(4096, 9);
  const browserId = 'erp_' + 'a'.repeat(32);
  const recoveryPostgres = image('postgres');
  const postgresRef = 'postgres@' + image('repo');
  const roles = ['backend', 'frontend'];
  const manifest = {
    format: 'sabalan-qualified-erp-artifacts/v1',
    commit: operations.commit, tree: operations.tree, sourceHash, operations: sha(JSON.stringify(operations)),
    browserId, recoveryPostgres, postgresRef,
    images: Object.fromEntries(roles.map(role => [role, {
      archiveGraph: { config: image(role), index: image(role + ' index'), platform: image(role + ' platform'),
        rootfsDiffIds: [image(role + ' layer')], archiveSha256: sha(archive), archiveBytes: archive.length },
      browser: role === 'backend' ? null : { id: browserId, nativeBuildId: browserId, manifestSha256: '6'.repeat(64) },
      uncompressedBytes: 8192,
    }])),
  };
  const raw = Buffer.from(JSON.stringify(manifest) + '\n');
  const pin = sha(raw);
  const directory = path.join(root, '.deploy-state', 'qualified-erp-' + pin);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(root, '.deploy-state/deployment.lock'), '');
  const partial = path.join(directory, 'backend.tar.partial');
  fs.writeFileSync(partial, archive.subarray(0, 2048), { mode: 0o400 });
  const images = Object.fromEntries(roles.map(role => {
    const { config, rootfsDiffIds } = manifest.images[role].archiveGraph;
    return [config, { Id: config, Os: 'linux', Architecture: 'amd64', RootFS: { Layers: rootfsDiffIds } }];
  }));
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\nexec "$TEST_NODE" "$TEST_DOCKER" "$@"\n', { mode: 0o700 });
  const dockerScript = path.join(temp, 'docker.mjs');
  fs.writeFileSync(dockerScript, `
const args = process.argv.slice(2);
const emit = value => console.log(JSON.stringify(value));
if (args.includes('config')) emit({name:'sabalanerp',services:{backend:{},frontend:{}}});
else if (args.includes('ps')) console.log(args.at(-1));
else if (args[0] === 'inspect' && args[1] === 'postgres') emit([{
  Config: {Labels:{'com.docker.compose.project':'sabalanerp','com.docker.compose.service':'postgres'}},
  State:{Health:{Status:'healthy'}},Image:${JSON.stringify(recoveryPostgres)}
}]);
else if (args[0] === 'inspect' && args[1] === 'backend') emit([{State:{Health:{Status:'starting'}}}]);
else if (args[0] === 'info') emit({Driver:'overlay2'});
else if (args[0] === 'image' && args[1] === 'inspect') {
  const images = ${JSON.stringify({ ...images, [postgresRef]: { Id: recoveryPostgres } })};
  emit([images[args[2]]]);
} else process.exit(99);
`);
  const envFile = path.join(temp, 'production.env');
  fs.writeFileSync(envFile, 'DEPLOYMENT_REPORT_DIR_HOST=./reports\n');
  const reserve = path.join(temp, 'reserve.json');
  const run = () => spawnSync('/bin/sh', [path.join(root, 'deploy/scripts/qualified-erp-artifact-host.sh'),
    root, envFile, 'receive', pin, raw.toString('base64url')], { cwd: root, encoding: 'utf8', env: {
    ...process.env, PATH: bin + ':' + process.env.PATH, TEST_PARTIAL: partial, TEST_RESERVE: reserve,
    TEST_DOCKER: dockerScript, TEST_NODE: process.execPath,
  } });
  const refused = run();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /Command failed: python3/);
  assert.equal(refused.stdout, '');
  assert.equal(fs.existsSync(partial), false);
  const plan = {
    format: 'sabalan-maintenance-image-selection/v2', applicationCommit: manifest.commit, applicationTree: manifest.tree,
    applicationSourceHash: sourceHash, inquirySourceCommit: null, imageStore: 'classic',
    target: { composeFile: 'docker-compose.prod.yml', qaPlanSha256: null }, operations, uploadPolicy: 'no-malware-scan',
    images: Object.fromEntries(roles.map(role => [role, { image: image(role), archiveFile: path.join(directory, role + '.tar'),
      archiveGraph: manifest.images[role].archiveGraph, browser: manifest.images[role].browser }])),
  };
  const expectedMetadata = raw.length + Buffer.byteLength(JSON.stringify(plan) + '\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(reserve)), { format: 'sabalan-storage-transfer/v1', directory,
    archiveBytes: 2 * archive.length + expectedMetadata, uncompressedBytes: 0, installArchiveBytes: 0 });
  for (const role of roles) fs.writeFileSync(path.join(directory, role + '.tar'), archive, { mode: 0o400 });
  assert.equal(run().status, 1);
  assert.equal(JSON.parse(fs.readFileSync(reserve)).archiveBytes, expectedMetadata);
  fs.symlinkSync(envFile, partial);
  fs.unlinkSync(reserve);
  assert.equal(run().status, 1);
  assert.equal(fs.existsSync(reserve), false);
  assert.ok(fs.lstatSync(partial).isSymbolicLink());
});
