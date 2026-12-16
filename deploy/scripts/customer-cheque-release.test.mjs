import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalGoPayload } from './lib/customer-allocation-go-manifest.mjs';

const hash = (digit, length = 64) => digit.repeat(length);
const image = digit => 'sha256:' + hash(digit);
const candidateImages = { backend: image('a'), frontend: image('b'), inquiry: image('c') };
const retainedImages = { backend: image('d'), frontend: image('e'), inquiry: image('f') };
const expected = {
  buildCommit: hash('1', 40), retainedCommit: hash('2', 40),
  candidateImages, retainedImages, migrationSha256: hash('3'),
};
const deploymentId = 'deploy-current-release';
const releaseId = 'current-release';
const previous = {
  PERFORMANCE_RELEASE_COMMIT: expected.retainedCommit,
  DEPLOYMENT_RELEASE_ID: 'previous-release',
};
const script = fileURLToPath(new URL('./customer-cheque-release.mjs', import.meta.url));

const prepare = (mode, state, overrides = {}) => {
  const values = { ...expected, deploymentId, releaseId, previous, ...overrides };
  return spawnSync(process.execPath, [
    script, 'prepare-admission', mode, state, values.migrationSha256,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DEPLOYMENT_ID: values.deploymentId,
      DEPLOYMENT_RELEASE_ID: values.releaseId,
      DEPLOYMENT_TARGET_COMMIT: values.buildCommit,
      DEPLOYMENT_BACKEND_IMAGE: values.candidateImages.backend,
      DEPLOYMENT_FRONTEND_IMAGE: values.candidateImages.frontend,
      DEPLOYMENT_INQUIRY_IMAGE: values.candidateImages.inquiry,
      DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT: JSON.stringify(values.previous),
      DEPLOYMENT_PREVIOUS_BACKEND_IMAGE: values.retainedImages.backend,
      DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE: values.retainedImages.frontend,
      DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE: values.retainedImages.inquiry,
      DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY: values.target,
      DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY: values.retained,
    },
  });
};

test('prepares intake and lifecycle for an ordinary release without a cheque approval', () => {
  const result = prepare('ordinary', 'CLOSED');
  assert.equal(result.status, 0, result.stderr);
  const manifest = {
    format: 'sabalan-customer-cheque-protected-release/v1',
    ...expected, retainedReleaseId: previous.DEPLOYMENT_RELEASE_ID, deploymentId, releaseId,
    mode: 'ordinary', previousScope: 'CLOSED', receipt: true, lifecycle: true,
  };
  assert.deepEqual(JSON.parse(result.stdout), {
    receipt: true, lifecycle: true,
    manifestSha256: createHash('sha256').update(canonicalGoPayload(manifest)).digest('hex'),
  });
});

test('binds ERP cheque admission to the exact candidate and retained service sets', () => {
  const transition = { target: 'erp-only', retained: 'legacy-inquiry', candidateImages: { ...candidateImages, inquiry: '' } };
  const steady = { ...transition, retained: 'erp-only', retainedImages: { ...retainedImages, inquiry: '' } };
  const admit = input => prepare('ordinary', 'RECEIPT', input);
  const first = admit(transition);
  const next = admit(steady);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(next.status, 0, next.stderr);
  assert.notEqual(first.stdout, next.stdout);
  for (const invalid of [
    { ...transition, candidateImages }, { ...transition, retainedImages: steady.retainedImages },
    { ...steady, retainedImages }, { ...steady, target: 'legacy-inquiry', candidateImages },
    { ...transition, target: 'unknown' }, { ...steady, retained: 'unknown' },
    { ...steady, candidateImages: { ...steady.candidateImages, backend: 'latest' } },
  ]) assert.equal(admit(invalid).status, 1);
});

test('preserves established cheque scopes through configuration and other continuity-only releases', () => {
  for (const [state, expectedReceipt] of [['CLOSED', undefined], ['LIFECYCLE', false], ['RECEIPT', true]]) {
    const result = prepare('continuity', state);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout ? JSON.parse(result.stdout).receipt : undefined, expectedReceipt);
  }
  assert.equal(JSON.parse(prepare('ordinary', 'LIFECYCLE').stdout).receipt, true);
});

test('an explicit lifecycle-only release closes intake and preserves established lifecycle operations', () => {
  for (const state of ['RECEIPT', 'LIFECYCLE']) {
    const result = prepare('lifecycle-only', state);
    assert.equal(result.status, 0, result.stderr);
    const admission = JSON.parse(result.stdout);
    assert.equal(admission.receipt, false);
    assert.equal(admission.lifecycle, true);
  }
  assert.equal(prepare('lifecycle-only', 'CLOSED').status, 1);
});

test('binds admission to exact operation, migration and immutable image identities', () => {
  const result = prepare('ordinary', 'RECEIPT');
  assert.equal(result.status, 0, result.stderr);
  for (const overrides of [
    { releaseId: 'another-release', deploymentId: 'deploy-another-release' },
    { retainedImages: { ...retainedImages, inquiry: image('7') } },
    { migrationSha256: hash('8') },
    { previous: { ...previous, DEPLOYMENT_RELEASE_ID: 'different-retained-release' } },
  ]) {
    const changed = prepare('ordinary', 'RECEIPT', overrides);
    assert.equal(changed.status, 0, changed.stderr);
    assert.notEqual(changed.stdout, result.stdout);
  }
  for (const overrides of [
    { deploymentId: 'deploy-not-this-release' },
    { migrationSha256: 'unverified' },
    { candidateImages: { ...candidateImages, backend: 'backend:latest' } },
    { previous: { ...previous, DEPLOYMENT_RELEASE_ID: '' } },
  ]) assert.equal(prepare('ordinary', 'CLOSED', overrides).status, 1);
  assert.equal(prepare('ordinary', 'UNPROVEN').status, 1);
});

test('checks the running backend image, commit and release identity before publication', () => {
  const script = new URL('./customer-cheque-release.mjs', import.meta.url);
  const releaseId = '20261206T083000Z-111111111111-release';
  const env = ['APP_COMMIT=' + expected.buildCommit, 'DEPLOYMENT_RELEASE_ID=' + releaseId];
  const backend = {
    State: { Running: true }, Image: candidateImages.backend,
    Config: { Env: env, Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': 'backend' } },
  };
  const verify = containers => spawnSync(process.execPath, [
    fileURLToPath(script), 'verify-started', candidateImages.backend, expected.buildCommit, releaseId,
  ], { input: JSON.stringify(containers), encoding: 'utf8' });
  assert.equal(verify([backend]).status, 0);
  assert.equal(verify([{ ...backend, Image: retainedImages.backend }]).status, 1);
  assert.equal(verify([{ ...backend, Config: { ...backend.Config, Env: [env[0], 'DEPLOYMENT_RELEASE_ID=wrong'] } }]).status, 1);
});

test('requires the journaled retained release ID even when another runtime uses the same commit and image', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cheque-retained-'));
  try {
    const deploymentId = 'deploy-test';
    const releaseId = 'test-retained';
    const sessionPath = join(directory, 'active-deployment-session.json');
    const session = {
      deploymentId,
      rollbackReleaseSet: { backend: retainedImages.backend },
      rollbackPerformanceEnvironment: { PERFORMANCE_RELEASE_COMMIT: expected.retainedCommit, DEPLOYMENT_RELEASE_ID: releaseId },
    };
    const entry = {
      sequence: 1, previousHash: null, event: 'deployment-prepared', deploymentId,
      details: { rollbackRuntimeReleaseId: releaseId, rollbackRuntimeCommit: expected.retainedCommit,
        rollbackRuntimeBackendImage: retainedImages.backend },
    };
    const unsigned = JSON.stringify(entry);
    writeFileSync(join(directory, 'active-deployment.jsonl'),
      JSON.stringify({ ...entry, hash: createHash('sha256').update(unsigned).digest('hex') }) + '\n');
    writeFileSync(sessionPath, JSON.stringify(session));
    const verify = observedRelease => spawnSync(process.execPath, [
      fileURLToPath(new URL('./customer-cheque-release.mjs', import.meta.url)), 'verify-retained', sessionPath, deploymentId,
    ], { input: JSON.stringify([{
      State: { Running: true }, Image: retainedImages.backend,
      Config: {
        Env: ['APP_COMMIT=' + expected.retainedCommit, 'DEPLOYMENT_RELEASE_ID=' + observedRelease],
        Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': 'backend' },
      },
    }]), encoding: 'utf8' });
    assert.equal(verify(releaseId).status, 0);
    assert.equal(verify('different-retained-release').status, 1);
    delete session.rollbackPerformanceEnvironment.DEPLOYMENT_RELEASE_ID;
    writeFileSync(sessionPath, JSON.stringify(session));
    assert.equal(verify(releaseId).status, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
