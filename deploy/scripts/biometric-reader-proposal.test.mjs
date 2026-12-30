import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readerProposal } from './biometric-reader-proposal.mjs';
import { verifyIndependentResponse } from './biometric-independent-response.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const file = obj => Buffer.from(JSON.stringify(obj) + '\n');

function observation(command = 'installation-drain-check') {
  const operationId = hash('test'), kind = 'installation-gate';
  const manifest = Object.freeze({earlyRecovery: hash('early')});
  const binding = Object.freeze({command, phase: 'TRAFFIC_BLOCKED', installation: null,
    reviewExpiresAt: 60000, heartbeat: hash('beat'), approvalSha256: hash('approval'),
    maintenanceSha256: hash('maintenance'), installationRequestSha256: hash('request'),
    rollbackReleaseSetSha256: hash('rollback')});
  const request = file({format: 'sabalan-biometric-review/v1', kind, operationId, ...binding});
  const readerRecovery = {inventorySha256: hash('inventory'), rollbackInventory: hash('previous'),
    workerDefinitionSha256: hash('definition')};
  const source = {operationId, heartbeat: binding.heartbeat, observedAt: 2000,
    drainIntentSha256: null, readerRecovery};
  const second = {...source, observedAt: 3000};
  const policy = {operationId, kind, command, manifest, ...readerRecovery,
    requestSha256: hash(request), sourceSha256: hash(file(source)), independentReadback: hash(file(second)),
    recoveryHandoff: hash('handoff'), rollbackReleaseSetSha256: binding.rollbackReleaseSetSha256,
    approvalSha256: binding.approvalSha256, validFrom: 1000, validUntil: 50000,
    observedAt: 2000, readBackAt: 3000, heartbeat: binding.heartbeat, unknownCount: 0,
    executorSha256: hash('executor'), readerRecoveryExecutorSha256: manifest.earlyRecovery,
    recoveryReadySha256: hash(JSON.stringify(readerRecovery))};
  function proposal() {
    const base = Object.freeze({...policy, binding, policySha256: hash(file(policy)), expiresAt: policy.validUntil});
    return readerProposal({base, policy, source, second});
  }
  return {proposal, policy, request};
}

test('drain check binds the recovery evidence without a drain intent', () => {
  const {proposal, policy} = observation();
  const result = proposal();
  assert.equal(result.readerRecovery.workerDefinitionSha256, policy.workerDefinitionSha256);
  assert.equal(result.executorSha256, policy.executorSha256);
  assert.equal(Object.hasOwn(result, 'drainIntentSha256'), false);
  policy.drainIntentSha256 = hash('intent');
  assert.throws(proposal, /BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN/);
});

test('a signed check cannot carry execution intent or replace the separate drain decision', () => {
  // Ephemeral unit-test key only. Nothing is written to custody or the transfer tree.
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const {proposal, request} = observation();
  const facts = proposal();
  const intent = hash('intent');
  function compare(extra, expected = facts) {
    const proof = {...facts, format: 'sabalan-biometric-installation-gate/v1', target: 'production',
      independentAdmission: facts.binding.approvalSha256, ...extra};
    const payload = file({format: 'sabalan-biometric-independent/v1', kind: facts.kind,
      approved: true, requestSha256: facts.requestSha256, proof});
    const signature = sign(null, Buffer.concat([Buffer.from('sabalan-biometric-independent/v1\n'), payload]), privateKey);
    const response = file({payload: payload.toString('base64'), signature: signature.toString('base64')});
    verifyIndependentResponse({proposal: expected, request, response, publicKey, now: 4000});
  }
  compare({});
  for (const extra of [{drainIntentSha256: intent}, {drainIntentSha256: null},
    {unknownCount: 1}, {readerRecovery: {}}, {executorSha256: hash('other')}]) {
    assert.throws(() => compare(extra), /BIOMETRIC_INDEPENDENT_RESPONSE_UNPROVEN/);
  }
  const drain = observation('installation-drain');
  assert.throws(drain.proposal, /BIOMETRIC_INDEPENDENT_EVIDENCE_UNPROVEN/);
  drain.policy.drainIntentSha256 = intent;
  const execution = drain.proposal();
  assert.throws(() => compare({}, execution), /BIOMETRIC_INDEPENDENT_RESPONSE_UNPROVEN/);
});
