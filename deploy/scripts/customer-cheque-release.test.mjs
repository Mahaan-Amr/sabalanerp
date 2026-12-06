import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalGoPayload } from './lib/customer-allocation-go-manifest.mjs';
import { verifyCustomerChequeQualification } from './customer-cheque-release.mjs';

const hash = (digit, length = 64) => digit.repeat(length);
const image = digit => 'sha256:' + hash(digit);
const candidateImages = { backend: image('a'), frontend: image('b'), inquiry: image('c') };
const retainedImages = { backend: image('d'), frontend: image('e'), inquiry: image('f') };
const expected = {
  buildCommit: hash('1', 40), retainedCommit: hash('2', 40),
  candidateImages, retainedImages, migrationSha256: hash('3'),
};
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const approval = { keyId: 'independent-qa', publicKey };
const evidence = {
  populatedMigration: { format: 'sabalan-customer-cheque-populated-migration/v1', ...expected,
    checks: { populatedMigration: true, receiptReadback: true, instrumentReadback: true, ledgerReadback: true } },
  retainedRollback: { format: 'sabalan-customer-cheque-retained-rollback/v1', ...expected,
    checks: { currentDataRollback: true, receiptReadback: true, instrumentReadback: true, ledgerReadback: true } },
  lifecycleAfterClosure: { format: 'sabalan-customer-cheque-lifecycle-after-closure/v1', ...expected,
    checks: { intakeClosed: true, coordinatedLifecycle: true, ledgerReadback: true } },
};
const evidenceBytes = artifacts => Object.fromEntries(Object.entries(artifacts).map(([field, artifact]) => [
  field, Buffer.from(typeof artifact === 'string' ? artifact : JSON.stringify(artifact)),
]));
const evidenceHashes = artifacts => Object.fromEntries(Object.entries(evidenceBytes(artifacts)).map(([field, bytes]) => [
  field, createHash('sha256').update(bytes).digest('hex'),
]));
const payload = {
  format: 'sabalan-customer-cheque-qualification/v1',
  keyId: approval.keyId,
  ...expected,
  receipt: false, lifecycle: true,
  evidence: evidenceHashes(evidence),
};
const envelope = (contents = payload) => ({
  payload: contents,
  signature: sign(null, Buffer.from(canonicalGoPayload(contents)), privateKey).toString('base64'),
});

test('accepts a lifecycle-only qualification for the exact release and rollback reader', () => {
  const result = verifyCustomerChequeQualification(envelope(), expected, approval, field => evidenceBytes(evidence)[field]);
  assert.equal(result.receipt, false);
  assert.equal(result.lifecycle, true);
  assert.match(result.manifestSha256, /^[a-f0-9]{64}$/);
});

test('rejects changed signatures, rollback images, migration catalog, and intake without lifecycle', () => {
  const { signature } = envelope();
  for (const [decision, observation] of [
    [{ payload: { ...payload, receipt: true }, signature }, expected],
    [envelope(), { ...expected, retainedImages: { ...retainedImages, backend: image('7') } }],
    [envelope(), { ...expected, migrationSha256: hash('8') }],
    [envelope({ ...payload, receipt: true, lifecycle: false }), expected],
    [envelope({ ...payload, evidence: { ...payload.evidence, lifecycleAfterClosure: '' } }), expected],
  ]) assert.throws(() => verifyCustomerChequeQualification(decision, observation, approval,
    field => evidenceBytes(evidence)[field]), /CUSTOMER_CHEQUE_QUALIFICATION_REJECTED/);
});

test('requires successful evidence for the exact release and rollback images even with independently signed hashes', () => {
  for (const artifacts of [
    { ...evidence, populatedMigration: 'arbitrary bytes' },
    { ...evidence, retainedRollback: { ...evidence.retainedRollback, retainedImages: candidateImages } },
    { ...evidence, lifecycleAfterClosure: { ...evidence.lifecycleAfterClosure,
      checks: { ...evidence.lifecycleAfterClosure.checks, intakeClosed: false } } },
  ]) {
    const signed = envelope({ ...payload, evidence: evidenceHashes(artifacts) });
    const bytes = evidenceBytes(artifacts);
    assert.throws(() => verifyCustomerChequeQualification(signed, expected, approval, field => bytes[field]),
      /CUSTOMER_CHEQUE_QUALIFICATION_REJECTED/);
  }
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
