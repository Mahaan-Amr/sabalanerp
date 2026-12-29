import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';

const [command, repository, sessionPath, deploymentId, releaseId, targetCommit, phase] = process.argv.slice(2);
const reports = path.dirname(sessionPath);
const pointer = path.join(reports, 'protected-configuration.current.json');
const journal = path.join(reports, 'active-deployment.jsonl');
const registryRoot = '/var/lib/sabalanerp/biometric-registry';
const receipt = 'protected-configuration-verified';
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function enrollment() {
  const directory = stat(registryRoot);
  if (!directory && !stat(pointer)) return null;
  assertProtectedLock(repository);
  assert.ok(directory?.isDirectory() && fs.realpathSync(registryRoot) === registryRoot);
  const pin = JSON.parse(readPinnedContent(pointer, undefined, { privatePlan: true, maximum: 1024 }));
  assert.deepEqual(Object.keys(pin).sort(), ['generation', 'recoveryReference']);
  assert.ok(Number.isSafeInteger(pin.generation) && pin.generation > 0 && valid(pin.recoveryReference));
  return pin;
}

function observe() {
  assertProtectedLock(repository);
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  assert.ok(session.deploymentId === deploymentId && session.releaseId === releaseId &&
    session.targetCommit === targetCommit && session.phase === phase && session.bootstrap === false);
  const file = stat(journal);
  assert.equal(file.mode & 0o077, 0);
  const raw = readPinnedContent(journal, undefined, { maximum: 16 * 1024 ** 2 }).toString('utf8');
  assert.ok(raw.endsWith('\n'));
  const rows = raw.slice(0, -1).split('\n').map(line => JSON.parse(line));
  let previousHash = null;
  for (const [index, { hash: digest, ...row }] of rows.entries()) {
    assert.ok(row.sequence === index + 1 && row.deploymentId === deploymentId &&
      row.previousHash === previousHash && hash(row) === digest);
    previousHash = digest;
  }
  assert.ok(rows[0].event === 'deployment-prepared' && rows[0].details.protectedConfigurationRequired === true);
  assert.equal(rows.at(-1).phase, phase);
  const current = enrollment();
  const initial = rows[0].details.protectedConfiguration;
  assert.ok(current && valid(initial.recoveryReference) && Number.isSafeInteger(initial.generation) && initial.generation > 0);
  if (phase === 'ROLLBACK_STARTED') {
    assert.ok(current.generation >= initial.generation &&
      (current.generation === initial.generation) === (current.recoveryReference === initial.recoveryReference));
  } else assert.deepEqual(current, initial);
  return { current, initial, rows, previousHash, dev: file.dev, ino: file.ino, size: file.size };
}

// Same wire format as deploymentHostJournal.ts. No caller-supplied receipt,
// staging file or detached writer. The synchronous append runs inside both leases.
function append(before, details) {
  assert.deepEqual(observe(), before);
  const fd = fs.openSync(journal, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
  try {
    const file = fs.fstatSync(fd);
    assert.ok(file.dev === before.dev && file.ino === before.ino && file.size === before.size);
    const now = Date.now();
    assert.ok(details.expiresAt > now);
    const row = { sequence: before.rows.length + 1, at: new Date(now).toISOString(),
      deploymentId, phase, event: receipt, previousHash: before.previousHash, details };
    fs.writeFileSync(fd, JSON.stringify({ ...row, hash: hash(row) }) + '\n');
    fs.fsyncSync(fd);
    assert.equal(observe().previousHash, hash(row));
  } finally { fs.closeSync(fd); }
}

// The controller's cut entry point is single-use. Subsequent checks must not
// replay the cut, publish a pointer, or claim a different database phase.
async function recheck(runtime, biometricOwner, before, unchanged, work) {
  const { registry, recovery, store } = runtime;
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  const lock = recovery.biometricHostIdentity();
  const cut = { deploymentId, releaseId, targetCommit, phase };
  const guard = async () => {
    assert.ok(await runtime.assertOwnership() === true && recovery.biometricHostIdentity() === lock);
    const active = await store.findActive();
    assert.ok(active && Object.entries(cut).every(([key, value]) => active[key] === value) &&
      active.owner === session.owner && active.leaseToken === session.leaseToken &&
      active.leaseExpiresAt.getTime() > Date.now() + 30000);
    assert.deepEqual(JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 })), session);
    assert.deepEqual(await runtime.validateDeploymentHostJournal(journal), before.rows);
    assert.deepEqual(observe(), before);
    return true;
  };
  assert.ok((stat(sessionPath).mode & 0o7777) === 0o600 &&
    typeof session.leaseToken === 'string' && /^[a-f0-9]{64}$/.test(session.leaseToken));
  await guard();
  const admitted = structuredClone(await runtime.readVerifiedCarrierProof());
  assert.ok(admitted?.format === 'sabalan-biometric-carriers/v1' && admitted.target === 'production' &&
    admitted.operationId === runtime.operationId && admitted.releaseId === releaseId &&
    admitted.recoveryReference === before.current.recoveryReference &&
    Number.isSafeInteger(admitted.expiresAt) && admitted.expiresAt > Date.now() &&
    [admitted.encryptedBackup, admitted.independentReadback, admitted.restore, admitted.independentAdmission]
      .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) &&
    Array.isArray(admitted.images) && admitted.images.length &&
    admitted.images.every(image => typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image)));
  const owner = biometricOwner({
    reports, deploymentId, releaseId, leaseToken: session.leaseToken, store,
    actor: runtime.actor, operationId: runtime.operationId, baseJson: runtime.baseJson,
    assertOwnership: guard, verifiedStorage: () => runtime.verifiedStorage(),
    checkpointStorage: runtime.checkpointStorage, inspectFleet: () => runtime.inspectFleet(),
  });
  const adapter = await recovery.createBiometricRecoveryAdapter({
    ...await owner.biometricCustody(), actor: owner.actor, operationId: owner.operationId,
    releaseId, action: 'verify', baseJson: owner.baseJson, assertControllerOwnership: guard,
    assertFirstInstallation: async () => false, sealPreparation: async () => false,
  });
  assert.equal(adapter.generation, before.current.generation);
  assert.equal(adapter.recoveryReference, before.current.recoveryReference);
  let decision;
  const lease = {
    ...adapter, baseJson: owner.baseJson, inspectFleet: owner.inspectFleet,
    async verifyBiometricAdmission(binding) {
      await guard();
      if (binding === undefined) return structuredClone(admitted);
      assert.ok(!unchanged && !decision);
      if (runtime.requestDeploymentReview) await runtime.requestDeploymentReview(structuredClone(binding));
      decision = structuredClone(await runtime.readVerifiedDeploymentProof());
      assert.deepEqual(decision.images, admitted.images);
      assert.deepEqual(decision.deployment, binding);
      return structuredClone(decision);
    },
  };
  const evidence = await work({ lease, registry });
  if (!unchanged) {
    assert.ok(decision);
    assert.deepEqual(await runtime.readVerifiedDeploymentProof(), decision);
  }
  assert.deepEqual(await runtime.readVerifiedCarrierProof(), admitted);
  await guard();
  assert.ok(admitted.expiresAt > Date.now() && (unchanged || decision.expiresAt > Date.now()));
  return evidence;
}

async function main() {
  const current = enrollment();
  if (command === 'legacy' || (command === 'status' && !current)) {
    assert.equal(current, null);
    if (command === 'legacy') assertProtectedLock(repository);
    // A resumed operation must not silently lose enrollment if both files disappear.
    if (stat(sessionPath)) {
      const first = readPinnedContent(journal, undefined, { maximum: 16 * 1024 ** 2 }).toString().split('\n', 1)[0];
      assert.equal(JSON.parse(first).details?.protectedConfigurationRequired, undefined);
    }
    if (command === 'status') process.stdout.write('legacy');
    return;
  }
  assert.ok(current);
  // Only the reviewed operations bundle may provide the live host bootstrap.
  // Never import a path from the deployment session or reconstruct an authority
  // from serialized claims. Missing provisioning blocks before maintenance.
  const { withDeploymentRegistry, withBiometricDeploymentAuthority, biometricOwner,
    withVerifiedDeploymentOwner } = await import('./biometric-registry-controller.mjs');
  if (typeof withVerifiedDeploymentOwner !== 'function') {
    throw new Error('BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE');
  }
  assert.ok([withDeploymentRegistry, withBiometricDeploymentAuthority, biometricOwner]
    .every(fn => typeof fn === 'function'));
  const { withBiometricCarriers } = await import('./biometric-registry-binding.mjs');
  const { runBiometricOperation } = await import('./biometric-registry-operations.mjs');
  const { readBack } = await import('./biometric-registry-checkpoint.mjs');
  if (command === 'status') return void process.stdout.write('protected');
  const before = observe();
  if (command === 'prepared') return;
  assert.deepEqual(before.current, current);
  const heartbeat = before.rows.at(-1);
  assert.ok(heartbeat.event === 'lease-heartbeat' && Date.parse(heartbeat.details.leaseExpiresAt) > Date.now());
  const unchanged = command === 'unchanged';
  const rollback = phase === 'ROLLBACK_STARTED';
  const record = command === 'record';
  if (unchanged) {
    assert.ok(['LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
      'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'].includes(phase));
    assert.ok(!before.rows.some(row => ['MUTATION_STARTED', 'ROLLBACK_STARTED', 'TRAFFIC_OPENED'].includes(row.phase)));
  } else assert.ok(record ? rollback || phase === 'SERVICES_DRAINED' :
    command === 'verify' && (rollback || ['REMOTE_CHECKPOINT_VERIFIED', 'GATES_PASSED'].includes(phase)));
  if (!unchanged) assert.equal(before.rows.filter(row => row.event === 'phase-transition').at(-1)?.phase, phase);
  const receipts = before.rows.filter(row => row.event === receipt);
  if (unchanged) assert.ok(receipts.length <= 1);
  else assert.equal(receipts.length, Number(rollback) + Number(!record));
  for (const [index, row] of receipts.entries()) {
    const pin = index ? current : before.initial;
    assert.ok(row.phase === (index ? 'ROLLBACK_STARTED' : 'SERVICES_DRAINED') &&
      row.details.releaseId === releaseId && row.details.targetCommit === targetCommit &&
      row.details.recoveryReference === pin.recoveryReference && row.details.generation === pin.generation &&
      row.details.checkpointReference === receipts[0].details.checkpointReference);
  }
  const action = unchanged || receipts.length ? 'verify' : 'checkpoint';
  const context = Object.freeze({ repository, sessionPath, deploymentId, releaseId, targetCommit, phase, action });
  // The registry owner binds the pinned recovery adapter to this action,
  // authenticates admission and seals the returned evidence before releasing custody.
  let entered = false, completed = false, bound = false, finalized = false;
  let details;
  let admittedUntil = Infinity;
  const work = async ({ lease, registry }) => {
    assert.ok(!entered && lease.releaseId === releaseId && lease.recoveryReference === current.recoveryReference);
    entered = true;
    const controller = { withProtectedLease: async (requested, id, work) => {
      assert.ok(requested === action && id === undefined && await lease.assertOwnership() === true);
      return work(lease);
    } };
    const result = await withBiometricCarriers(lease, registry,
      () => runBiometricOperation(controller, registry, action));
    assert.equal(result.operationId, lease.operationId);
    if (action === 'verify') assert.equal(result.reference, current.recoveryReference);
    const evidence = await lease.evidence();
    assert.ok(evidence.generation === current.generation && evidence.recoveryReference === current.recoveryReference &&
      typeof evidence.journalAnchor === 'string' && /^[a-f0-9]{64}$/.test(evidence.journalAnchor));
    if (unchanged) {
      // No new cut is authorized while aborting an unchanged release.
      assert.ok(await lease.assertOwnership() === true);
      assert.deepEqual(observe(), before);
      completed = true;
      return evidence;
    }
    const checkpointReference = receipts.length ? receipts[0].details.checkpointReference : result.reference;
    assert.ok(valid(checkpointReference) && checkpointReference !== current.recoveryReference &&
      checkpointReference !== before.initial.recoveryReference);
    // Compare the historical cut to its original committed state, never restore it over a newer one.
    await readBack(lease, checkpointReference, await readBack(lease, before.initial.recoveryReference));
    const binding = Object.freeze({ deploymentId, releaseId, targetCommit, phase, checkpointReference, ...current });
    // The pinned verifier must authenticate the exact cut as well as carrier admission.
    const proof = await lease.verifyBiometricAdmission(binding);
    assert.deepEqual(proof.deployment, binding);
    assert.ok(proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
      proof.releaseId === releaseId && proof.operationId === lease.operationId &&
      proof.recoveryReference === current.recoveryReference);
    const { encryptedBackup, independentReadback, restore, independentAdmission, expiresAt } = proof;
    assert.ok([encryptedBackup, independentReadback, restore, independentAdmission].every(
      value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
    assert.ok(await lease.currentBiometricReference() === current.recoveryReference &&
      await lease.assertOwnership() === true && Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
    admittedUntil = expiresAt;
    if (record) details = { format: 'sabalan-protected-configuration/v1', releaseId, targetCommit,
      checkpointReference, ...current, encryptedBackup, independentReadback, restore, independentAdmission, expiresAt };
    else assert.deepEqual(observe(), before);
    completed = true;
    return evidence;
  };

  // Each CLI invocation acquires its own in-process authority under inherited
  // FD 9. The host resolves identity, storage and verifier independently of
  // this request. Return the audit evidence to that owner for durable sealing.
  assert.ok(repository === '/opt/sabalanerp' && /^[a-f0-9]{40}$/.test(targetCommit) &&
    sessionPath === path.join(reports, 'active-deployment-session.json'));
  await withVerifiedDeploymentOwner(Object.freeze({ ...context, command }), async runtime => {
    assert.ok(!bound && runtime.reports === reports && runtime.deploymentId === deploymentId &&
      runtime.releaseId === releaseId && await runtime.assertOwnership() === true);
    bound = true;
    const evidence = await withBiometricDeploymentAuthority(runtime, () => record
      ? withDeploymentRegistry(context, work)
      : recheck(runtime, biometricOwner, before, unchanged, work));
    // withDeploymentRegistry re-reads the independent decision and verifies
    // the fleet AFTER work returns. Do not journal an interim acceptance.
    assert.ok(completed && await runtime.assertOwnership() === true && Date.now() < admittedUntil);
    if (record) append(before, details);
    else assert.deepEqual(observe(), before);
    finalized = true;
    return evidence;
  });
  assert.ok(finalized && Date.now() < admittedUntil);
  assert.deepEqual(enrollment(), current);
}

try { await main(); } catch (error) {
  console.error(error?.message === 'BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE'
    ? 'BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE'
    : 'Protected configuration ownership or independent verification failed.');
  process.exitCode = 1;
}
