import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyHandoff } from '../../deploy/scripts/premutation-maintenance-handoff.mjs';

const previous = 'deploy-previous-release';
const baseline = 'a'.repeat(40);
const target = 'b'.repeat(40);
const roles = ['backend', 'frontend', 'inquiry', 'nginx', 'postgres'];
const gates = [
  'postgres-query-and-isolated-write', 'inquiry-sqlite-integrity', 'backend-readiness',
  'frontend-health', 'inquiry-health', 'nginx-health', 'contracts-storage', 'hr-storage',
  'accounting-storage', 'dispatch-storage', 'support-storage', 'performance-export-storage',
  'uploads-storage', 'database-file-references', 'database-connection-capacity',
];

function fixture(interveningPhase = 'SERVICES_DRAINED') {
  const images = Object.fromEntries(roles.map((role, index) => [role, 'sha256:' + String(index).repeat(64)]));
  const containers = Object.fromEntries(roles.map(role => [role, { image: images[role], health: 'healthy',
    ...(['backend', 'frontend', 'inquiry'].includes(role) ? { sourceCommit: baseline } : {}) }]));
  const entries = [];
  for (const [phase, event] of [
    ['PREFLIGHT', 'deployment-prepared'], [interveningPhase, 'phase-transition'],
    ['RECOVERY_REQUIRED', 'deployment-finished'],
  ]) {
    const unsigned = {
      sequence: entries.length + 1, at: '2026-12-01T06:39:19Z', deploymentId: previous,
      phase, event, previousHash: entries.at(-1)?.hash ?? null,
      ...(event === 'deployment-prepared' && { details: {
        rollbackRuntimeCommit: baseline, rollbackRuntimeBackendImage: images.backend,
      } }),
    };
    entries.push({ ...unsigned, hash: createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') });
  }
  return [
    { format: 'sabalan-premutation-maintenance-handoff/v1', previousOperation: previous,
      baselineCommit: baseline, targetCommit: target, gateReportId: 'incident-baseline', images, containers },
    { deploymentId: 'deploy-next-release', releaseId: 'next-release', targetCommit: target, phase: 'MAINTENANCE_REQUESTED', bootstrap: false, rollbackReleaseSet: images },
    { deploymentId: previous, releaseId: 'previous-release' },
    entries,
    { format: 'sabalan-deployment-report', version: 1, mode: 'PREVIOUS_UNCHANGED', deploymentId: 'incident-baseline',
      targetCommit: baseline, createdAt: '2026-12-01T07:39:19Z', gates: gates.map(name => ({ name, passed: true })) },
    structuredClone(containers),
    { priorTerminal: true, newLease: true, advisoryOwned: true },
  ];
}

test('a fresh protected release can take ownership of a terminal pre-checkpoint hold', () => {
  assert.doesNotThrow(() => verifyHandoff(...fixture()));
});

test('an earlier mutation or checkpoint blocks the handoff', () => {
  for (const phase of ['MUTATION_STARTED', 'REMOTE_CHECKPOINT_VERIFIED']) {
    assert.throws(() => verifyHandoff(...fixture(phase)));
  }
});

test('changed owner, incomplete health and missing leases fail closed', () => {
  for (const mutate of [
    args => { args[2].deploymentId = 'deploy-foreign-operation'; },
    args => { args[4].gates.pop(); },
    args => { args[5].frontend.image = args[5].backend.image; },
    args => { args[6].advisoryOwned = false; },
    args => { args[6].newLease = false; },
    args => { args[6].priorTerminal = false; },
  ]) {
    const args = fixture();
    mutate(args);
    assert.throws(() => verifyHandoff(...args));
  }
});

test('terminal reconciliation requires the prior runtime and the advisory owner before the new lease', () => {
  const args = fixture();
  args[1].phase = 'PREFLIGHT';
  args[6].newLease = false;
  assert.doesNotThrow(() => verifyHandoff(...args, true));
  args[6].advisoryOwned = false;
  assert.throws(() => verifyHandoff(...args, true));
  args[6].advisoryOwned = true;
  args[6].newLease = true;
  assert.throws(() => verifyHandoff(...args, true));
});
