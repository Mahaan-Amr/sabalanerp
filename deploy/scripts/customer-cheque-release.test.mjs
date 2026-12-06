import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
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
const payload = {
  format: 'sabalan-customer-cheque-qualification/v1',
  keyId: approval.keyId,
  ...expected,
  receipt: false, lifecycle: true,
  evidence: { populatedMigration: hash('4'), retainedRollback: hash('5'), lifecycleAfterClosure: hash('6') },
};
const envelope = (contents = payload) => ({
  payload: contents,
  signature: sign(null, Buffer.from(canonicalGoPayload(contents)), privateKey).toString('base64'),
});

test('accepts a lifecycle-only qualification for the exact release and rollback reader', () => {
  const result = verifyCustomerChequeQualification(envelope(), expected, approval);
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
  ]) assert.throws(() => verifyCustomerChequeQualification(decision, observation, approval), /CUSTOMER_CHEQUE_QUALIFICATION_REJECTED/);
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
