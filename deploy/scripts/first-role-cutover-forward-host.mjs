import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFirstRoleHostLock, readFirstRolePrivateFile, withFirstRoleRuntimeEnvironment } from './first-role-cutover-host-environment.mjs';
import { inspectContainers, preflightFirstDatabaseRoleSplitRelease, writePin } from './protected-database-role-pin.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const reject = () => { throw new Error('FIRST_ROLE_FORWARD_PREFLIGHT_UNPROVEN'); };
const commit = /^[a-f0-9]{40}$/;
const sha = /^[a-f0-9]{64}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const identity = /^[A-Za-z0-9_-]{1,160}$/;
const keys = ['beforeSha256', 'controlImage', 'format', 'migrationSha256', 'operationsCommit', 'runtimeCommit', 'stagedSha256'];

export function validateFirstRoleForwardPlan(plan) {
  if (!plan || Object.keys(plan).sort().join(',') !== keys.join(',')
    || plan.format !== 'sabalan-first-role-forward-plan/v1'
    || ![plan.operationsCommit, plan.runtimeCommit].every(value => typeof value === 'string' && commit.test(value))
    || typeof plan.controlImage !== 'string' || !image.test(plan.controlImage)
    || ![plan.beforeSha256, plan.stagedSha256, plan.migrationSha256].every(value => typeof value === 'string' && sha.test(value))
    || plan.beforeSha256 === plan.stagedSha256) reject();
  return plan;
}

const run = (name, args, root, env = process.env) => execFileSync(name, args, {
  cwd: root, env, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
});

function envOf(row, key) {
  const matches = row?.Config?.Env?.filter(entry => entry.startsWith(key + '='));
  const value = matches?.length === 1 ? matches[0].slice(key.length + 1) : '';
  if (!identity.test(value)) reject();
  return value;
}

function preflight(root, operations, planFile, planHash, envFile, composeFile, secretDir, pinFile, ids) {
  assertFirstRoleHostLock(root);
  const bytes = readFirstRolePrivateFile(planFile, 16_384).bytes;
  if (!sha.test(planHash) || hash(bytes) !== planHash || ids.length !== 5 || !path.isAbsolute(composeFile)) reject();
  const plan = validateFirstRoleForwardPlan(JSON.parse(bytes));
  const [control] = JSON.parse(run('docker', ['image', 'inspect', plan.controlImage], root));
  if (control?.Id !== plan.controlImage || control.Config?.Labels?.['io.sabalan.performance.source-commit'] !== plan.operationsCommit
    || run('git', ['rev-parse', 'HEAD'], operations).toString().trim() !== plan.operationsCommit
    || run('git', ['status', '--porcelain', '--untracked-files=no'], operations).length !== 0) reject();

  for (const [file, expected] of [['legacy-catalog.json', plan.beforeSha256], ['staged-catalog.json', plan.stagedSha256]]) {
    if (hash(readFirstRolePrivateFile(path.join(secretDir, file), 4 * 1024 * 1024).bytes) !== expected) reject();
  }
  const original = readFirstRolePrivateFile(envFile).bytes;
  const credential = readFirstRolePrivateFile(path.join(secretDir, 'runtime-credential'), 43).bytes;
  const rows = inspectContainers(ids);
  const backend = rows.find(row => row.Config?.Labels?.['com.docker.compose.service'] === 'backend');
  const frontend = rows.find(row => row.Config?.Labels?.['com.docker.compose.service'] === 'frontend');
  const releaseId = envOf(backend, 'DEPLOYMENT_RELEASE_ID');
  const browserBuildId = envOf(frontend, 'SABALAN_BROWSER_BUILD_ID');
  if (browserBuildId !== frontend.Config.Labels?.['io.sabalan.browser.build-id']) reject();

  const tmp = mkdtempSync(path.join(path.dirname(envFile), '.first-role-preflight-'));
  let proposed;
  try {
    proposed = withFirstRoleRuntimeEnvironment(original, credential);
    const proposedFile = path.join(tmp, 'proposed.env');
    writeFileSync(proposedFile, proposed, { flag: 'wx', mode: 0o600 });
    const render = file => JSON.parse(run('docker', ['compose', '--env-file', file, '-f', composeFile, 'config', '--format', 'json'], root, {
      ...process.env, COMPOSE_PROFILES: 'deployment', DEPLOYMENT_RELEASE_ID: releaseId, DEPLOYMENT_BROWSER_BUILD_ID: browserBuildId,
    }));
    const before = render(envFile);
    const { afterPin, releaseCommit, containers } = preflightFirstDatabaseRoleSplitRelease(before, render(proposedFile), rows);
    const runningBackendEnv = backend.Config.Env;
    if (releaseCommit !== plan.runtimeCommit || !readFirstRolePrivateFile(envFile).bytes.equals(original)
      || !Object.entries(before.services.backend.environment).every(([key, value]) =>
        runningBackendEnv.filter(entry => entry.startsWith(key + '=')).join('') === `${key}=${value ?? ''}`)) reject();
    assertFirstRoleHostLock(root);
    writePin(pinFile, afterPin);
    const binding = { beforeSha256: plan.beforeSha256, stagedSha256: plan.stagedSha256, migrationSha256: plan.migrationSha256,
      beforeEnvironmentSha256: hash(original), afterEnvironmentSha256: hash(proposed) };
    return [plan.controlImage, releaseId, browserBuildId, Buffer.from(JSON.stringify(binding)).toString('hex'), containers.postgres].join(' ');
  } finally {
    original.fill(0);
    proposed?.fill(0);
    credential.fill(0);
    rmSync(tmp, { recursive: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(preflight(...process.argv.slice(2, 10), process.argv.slice(10))); }
  catch {
    console.error('The first-role plan, immutable release or effective database configuration could not be verified.');
    process.exitCode = 1;
  }
}
