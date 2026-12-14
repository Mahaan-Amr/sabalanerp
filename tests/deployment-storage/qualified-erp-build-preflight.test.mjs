import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const postgresId = 'sha256:' + 'd'.repeat(64);
const postgresRef = 'postgres@sha256:' + 'e'.repeat(64);

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-qualified-build-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'repository');
  const bin = path.join(temp, 'bin');
  for (const dir of [root, bin, path.join(root, '.deploy-state'), path.join(root, 'frontend/src'), path.join(root, 'backend/src')]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const sourceFiles = [
    'backend/scripts/maintenance-image-binding.mjs', 'backend/scripts/preserved-clamav-policy.mjs',
    'deploy/scripts/erp-blue-green-candidate.mjs', 'deploy/scripts/maintenance-image-selection.mjs',
    'deploy/scripts/prebuilt-release-plan.mjs', 'deploy/scripts/preserved-clamav.mjs',
    'deploy/scripts/production-image-execution-binding.mjs', 'deploy/scripts/qualified-erp-artifact-host.sh',
    'deploy/scripts/protected-erp-target.mjs', 'deploy/scripts/release-compose-file.sh',
    'deploy/scripts/qa-rehearsal-target.mjs', 'deploy/scripts/qa-remote-mount-guard.mjs',
    'deploy/scripts/qualified-erp-artifacts.mjs', 'deploy/scripts/serving-application-topology.mjs',
    'scripts/performance-source-identity.mjs',
  ];
  for (const name of sourceFiles) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(fileURLToPath(new URL('../../' + name, import.meta.url)), target);
  }
  const capacityMarker = path.join(temp, 'capacity');
  fs.writeFileSync(path.join(root, 'deploy/scripts/storage-preflight.sh'), 'set -eu\nprintf capacity > "$TEST_CAPACITY_MARKER"\n');
  const envFile = path.join(temp, 'production.env');
  fs.writeFileSync(envFile, 'DEPLOYMENT_REPORT_DIR_HOST=./reports\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '/.deploy-state/\n');
  fs.writeFileSync(path.join(root, '.deploy-state/deployment.lock'), '');
  fs.writeFileSync(path.join(root, 'frontend/src/page.tsx'), 'export const page = "Blue";\n');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = message => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const serving = commit('Serving ERP');
  fs.writeFileSync(path.join(root, 'frontend/src/page.tsx'), 'export const page = "Green";\n');
  const frontendOnly = commit('Change frontend page');
  fs.writeFileSync(path.join(root, 'backend/src/runtime.ts'), 'export const behavior = "Changed backend";\n');
  const backendChange = commit('Change backend runtime');
  git('checkout', '--detach', '--quiet', serving);
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\nexec "$TEST_NODE" "$TEST_DOCKER" "$@"\n', { mode: 0o700 });
  const dockerScript = path.join(temp, 'docker.mjs');
  fs.writeFileSync(dockerScript, `
const args = process.argv.slice(2);
const emit = value => console.log(JSON.stringify(value));
const ids = { backend:'a'.repeat(64), frontend:'b'.repeat(64), postgres:'c'.repeat(64) };
const idsByService = Object.fromEntries(Object.entries(ids).map(([service,id]) => [id, service]));
if (args.includes('config')) emit({name:'sabalanerp',services:{backend:{},frontend:{}}});
else if (args.includes('ps')) console.log(ids[args.at(-1)]);
else if (args[0] === 'inspect') emit(args.slice(1).map(id => {
  const role = idsByService[id];
  const commit = process.env.TEST_RUNNING_COMMIT;
  return { Id:id, Image:role === 'postgres' ? '${postgresId}' : 'sha256:' + id,
    Config:{ Env:['DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only','APP_COMMIT='+commit], Labels:{
      'com.docker.compose.project':'sabalanerp', 'com.docker.compose.service':role, 'com.docker.compose.oneoff':'False',
      'io.sabalan.release.application-topology':'erp-only', 'io.sabalan.performance.source-commit':commit,
    }}, State:{Status:'running',Running:true,Health:{Status:'healthy'}} };
}));
else if (args[0] === 'image' && args[1] === 'inspect') emit([{
  Id:args[2] === '${postgresRef}' ? '${postgresId}' : args[2], Config:{Labels:{
    'io.sabalan.performance.source-commit':process.env.TEST_RUNNING_COMMIT, 'io.sabalan.release.application-topology':'erp-only',
  }},
}]);
else process.exit(99);
`);
  const run = (target, observed = serving, { lane = [], extraEnvironment = {} } = {}) => {
    fs.rmSync(capacityMarker, { force: true });
    const result = spawnSync('/bin/sh', [path.join(root, 'deploy/scripts/qualified-erp-artifact-host.sh'),
      root, envFile, ...lane, 'preflight', target, postgresId, postgresRef], { cwd: root, encoding: 'utf8', env: {
      ...process.env, PATH:bin + ':' + process.env.PATH, TEST_DOCKER:dockerScript, TEST_NODE:process.execPath,
      TEST_CAPACITY_MARKER:capacityMarker, TEST_RUNNING_COMMIT:observed, ...extraEnvironment,
    } });
    return { ...result, capacityChecked:fs.existsSync(capacityMarker) };
  };
  return { run, git, envFile, serving, frontendOnly, backendChange };
}

test('external build preflight admits a frontend-only candidate while the checkout stays on the serving ERP release', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const { run, git, serving, frontendOnly } = fixture(t);
  const result = run(frontendOnly);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.capacityChecked, true);
  assert.equal(git('rev-parse', 'HEAD'), serving);
});

test('external build preflight still requires the candidate checkout for a protected backend change', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const { run, git, backendChange } = fixture(t);
  const refused = run(backendChange);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /QUALIFIED_TARGET_CHECKOUT_CHANGED/);
  assert.equal(refused.capacityChecked, false);

  git('checkout', '--detach', '--quiet', backendChange);
  const protectedBuild = run(backendChange);
  assert.equal(protectedBuild.status, 0, protectedBuild.stderr);
  assert.equal(protectedBuild.capacityChecked, true);
});

test('external build preflight refuses a checkout that disagrees with the serving container source', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const { run, git, serving, frontendOnly } = fixture(t);
  const refused = run(frontendOnly, frontendOnly);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /QUALIFIED_SERVING_CONTAINER_UNPROVEN/);
  assert.equal(refused.capacityChecked, false);
  assert.equal(git('rev-parse', 'HEAD'), serving);
});

test('external build preflight rejects QA backup custody on the default production entry before requesting capacity', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const { run, envFile, serving } = fixture(t);
  fs.appendFileSync(envFile, 'DEPLOYMENT_BACKUP_TARGET=qa\nDEPLOYMENT_BACKUP_USER=sabalan-qa-backup\n');
  const result = run(serving);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /PROTECTED_ERP_TARGET_MIXED/);
  assert.equal(result.capacityChecked, false);
});

test('external build preflight rejects inherited or forged QA plan arguments before requesting capacity', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, t => {
  const { run, serving } = fixture(t);
  const planFile = '/srv/sabalanerp-qa/claimed.json';
  const pin = 'a'.repeat(64);
  const inherited = run(serving, serving, { extraEnvironment: {
    DEPLOYMENT_QA_REHEARSAL_PLAN_FILE: planFile, DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256: pin,
  } });
  assert.equal(inherited.status, 1, inherited.stderr);
  assert.match(inherited.stderr, /QUALIFIED_HOST_ENVIRONMENT_MIXED/);
  assert.equal(inherited.capacityChecked, false);

  const forged = run(serving, serving, { lane: ['--qa', planFile, pin] });
  assert.notEqual(forged.status, 0, forged.stderr);
  assert.equal(forged.capacityChecked, false);
});
