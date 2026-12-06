import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseEnvironmentKeys, validateReleaseEnvironment } from './performance-deployment-environment.mjs';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const environment = Object.fromEntries(releaseEnvironmentKeys.map((key) => [key,
  key.endsWith('_COMMIT') ? 'a'.repeat(40) : key.endsWith('_IMAGE') ? `sha256:${'b'.repeat(64)}` : 'c'.repeat(64)]));
assert.deepEqual(validateReleaseEnvironment(environment), environment);
assert.throws(() => validateReleaseEnvironment({ ...environment, JWT_SECRET: 'never journal secrets' }));
assert.throws(() => validateReleaseEnvironment({ ...environment, PERFORMANCE_RELEASE_COMMIT: "'; touch /tmp/injected; '" }));
const priorRelease = '20261206T084500Z-123456789abc-release';
const captured = spawnSync(process.execPath, ['scripts/performance-deployment-environment.mjs', 'capture'], {
  input: JSON.stringify([{ Config: { Env: [...Object.entries(environment).map(([key,value]) => `${key}=${value}`),
    'DEPLOYMENT_RELEASE_ID=' + priorRelease, 'PERFORMANCE_PROMOTION_ATTESTATION_KEY_BASE64=private-secret', 'JWT_SECRET=another-secret', `APP_COMMIT=${'d'.repeat(40)}`] } }]), encoding: 'utf8',
});
assert.equal(captured.status, 0, captured.stderr);
assert.deepEqual(JSON.parse(captured.stdout), { ...environment, DEPLOYMENT_RELEASE_ID: priorRelease });
assert.ok(!captured.stdout.includes('secret'));
process.env.APP_COMMIT = 'd'.repeat(40);
const directory = mkdtempSync(path.join(os.tmpdir(), 'sabalan-runtime-rollback-'));
try {
  const session = path.join(directory, 'session.json');
  writeFileSync(session, JSON.stringify({ rollbackPerformanceEnvironment: JSON.parse(captured.stdout) }));
  const restored = spawnSync(process.execPath, ['scripts/performance-deployment-environment.mjs', 'restore', session], { encoding: 'utf8' });
  assert.equal(restored.status, 0, restored.stderr);
  assert.ok(restored.stdout.includes("export APP_COMMIT='" + environment.PERFORMANCE_RELEASE_COMMIT + "'\n"));
  assert.ok(restored.stdout.includes("export DEPLOYMENT_RUNTIME_RELEASE_ID='" + priorRelease + "'\n"));
  assert.ok(!restored.stdout.includes('export DEPLOYMENT_RELEASE_ID='));
  writeFileSync(session, JSON.stringify({ rollbackPerformanceEnvironment: { PERFORMANCE_RELEASE_COMMIT: 'invalid' } }));
  const rejected = spawnSync(process.execPath, ['scripts/performance-deployment-environment.mjs', 'restore', session], { encoding: 'utf8' });
  assert.notEqual(rejected.status, 0);
  assert.equal(rejected.stdout, '');
} finally { rmSync(directory, { recursive: true, force: true }); }
const deploy = readFileSync('deploy/scripts/deploy.sh', 'utf8');
assert.ok(deploy.indexOf('DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT=') < deploy.indexOf(' control prepare\n'));
assert.match(deploy, /phase RELEASE_STARTED\s+refresh_performance_database_identity\s+remaining=/);
console.log('performance deployment environment tests passed');
