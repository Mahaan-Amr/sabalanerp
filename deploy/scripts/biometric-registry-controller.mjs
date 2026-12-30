import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { configurationState, digest, privateDocument, required } from './biometric-registry-state.mjs';
import { biometricProductionOverlay, verifyBiometricFleet, registrySource, withBiometricCarriers } from './biometric-registry-binding.mjs';
import { readBack, snapshot } from './biometric-registry-checkpoint.mjs';
import { isLiveDeploymentOwner, withVerifiedDeploymentOwner, withComposeOwner } from './biometric-registry-host.mjs';

export { withVerifiedDeploymentOwner };
export { initializeBiometricMaintenance, inspectBiometricInstallation, inspectEarlyBiometricInstallation,
  reconcileBiometricInstallationPointer, withVerifiedBiometricInstallation,
  withVerifiedInterruptedDrainObservation, withVerifiedReaderRecoveryObservation } from './biometric-registry-host.mjs';

const owners = new AsyncLocalStorage();

// Only the reviewed host bootstrap may supply the pinned backend modules, live
// owner and independent verifier. Never resolve a provider from session JSON.
export async function withBiometricDeploymentAuthority(authority, work) {
  required(!owners.getStore() && isLiveDeploymentOwner(authority) && typeof authority?.readVerifiedDeploymentProof === 'function',
    'BIOMETRIC_INDEPENDENT_VERIFIER_REQUIRED');
  required(typeof authority.readVerifiedCarrierProof === 'function' &&
    typeof authority.sealBiometricEvidence === 'function', 'BIOMETRIC_EVIDENCE_OWNER_REQUIRED');
  const scope = { authority, live: true, pid: process.pid, lock: authority.recovery.biometricHostIdentity() };
  try { return await owners.run(scope, work); }
  finally { scope.live = false; }
}

function validProof(proof, owner, reference) {
  required(proof?.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
    proof.operationId === owner.operationId && proof.releaseId === owner.releaseId &&
    proof.recoveryReference === reference && Number.isSafeInteger(proof.expiresAt) && proof.expiresAt > Date.now() &&
    [proof.encryptedBackup, proof.independentReadback, proof.restore, proof.independentAdmission].every(digest) &&
    Array.isArray(proof.images) && proof.images.length && proof.images.every(image => /^sha256:[a-f0-9]{64}$/.test(image)));
}

// Used both by the host checkpoint cut and by the authorized private writer.
export function biometricOwner(owner) {
  const state = configurationState(owner.reports);
  const guard = async () => required(await owner.assertOwnership() === true);
  const custody = { operationId: owner.operationId, guard,
    pinPreparation: record => owner.pinPreparation(record),
    verifyPreparation: (record, evidence) => owner.verifyPreparation(record, evidence) };
  return {
    actor: owner.actor, operationId: owner.operationId, releaseId: owner.releaseId, baseJson: owner.baseJson,
    inspectFleet: () => owner.inspectFleet(),
    assertFirstInstallation: () => owner.assertFirstInstallation(),
    assertOwnership: () => owner.assertOwnership(),
    async biometricCustody() {
      await guard();
      const { localRoot, remoteRoot, memoryRoot, journalRoot, journalAnchor } = await owner.verifiedStorage();
      const { readSecret, readConfiguredFile } = owner.checkpointStorage;
      const localKey = await readSecret('DEPLOYMENT_LOCAL_ROLLBACK_KEY');
      const remotePublicKey = await readConfiguredFile('DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY');
      await guard();
      return { store: owner.store, deploymentId: owner.deploymentId, deploymentReleaseId: owner.releaseId,
        leaseToken: owner.leaseToken, localRoot, remoteRoot, memoryRoot, journalRoot, journalAnchor,
        localKey, remotePublicKey };
    },
    currentConfiguration: state.current,
    sealBiometricPreparation: evidence => state.sealBiometricPreparation(evidence, custody),
    commitBiometricEvidence: evidence => state.publish(evidence, custody),
  };
}

function commandFor(context, runtime) {
  // 962939ae passes action, not the command. At REMOTE_CHECKPOINT_VERIFIED
  // both unchanged and verify use action=verify. Never infer one from missing proof.
  const [command, ...args] = process.argv.slice(2);
  const { repository, sessionPath, deploymentId, releaseId, targetCommit, phase } = context;
  if (isDeepStrictEqual(args, [repository, sessionPath, deploymentId, releaseId, targetCommit, phase])) {
    required(runtime.command === undefined || runtime.command === command);
    return command;
  }
  // An embedded bootstrap can bind the original command in the owning scope.
  return runtime.command;
}

function checkCut(command, cut, action, entries, pinned) {
  const {phase, releaseId, targetCommit} = cut;
  const rollback = phase === 'ROLLBACK_STARTED';
  if (command === 'verify-enrollment') {
    const installed = entries.filter(row => row.event === 'biometric-installation-completed');
    required(action === 'checkpoint' && phase === 'GATES_PASSED' && pinned.generation === 1 &&
      entries.filter(row => row.event === 'phase-transition').at(-1)?.phase === phase &&
      !entries.some(row => row.event === 'protected-configuration-verified') &&
      installed.length === 1 && installed[0].phase === 'MUTATION_STARTED' &&
      installed[0].details.releaseId === releaseId && installed[0].details.targetCommit === targetCommit &&
      installed[0].details.generation === 1 && installed[0].details.recoveryReference === pinned.recoveryReference);
    return undefined;
  }
  const initial = entries[0].details.protectedConfiguration;
  required(digest(initial?.recoveryReference) && Number.isSafeInteger(initial.generation) && initial.generation > 0);
  if (rollback) {
    required(pinned.generation >= initial.generation &&
      (pinned.generation === initial.generation) === (pinned.recoveryReference === initial.recoveryReference));
  } else required(isDeepStrictEqual(initial, pinned));
  const receipts = entries.filter(row => row.event === 'protected-configuration-verified');
  if (command === 'unchanged') {
    required(['LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
      'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'].includes(phase) && receipts.length <= 1 &&
      !entries.some(row => ['MUTATION_STARTED', 'ROLLBACK_STARTED', 'TRAFFIC_OPENED'].includes(row.phase)));
  } else {
    required(command === 'record' ? rollback || phase === 'SERVICES_DRAINED' :
      command === 'verify' && (rollback || ['REMOTE_CHECKPOINT_VERIFIED', 'GATES_PASSED'].includes(phase)));
    required(entries.filter(row => row.event === 'phase-transition').at(-1)?.phase === phase &&
      receipts.length === Number(rollback) + Number(command === 'verify'));
  }
  required(action === (command === 'unchanged' || receipts.length ? 'verify' : 'checkpoint'));
  for (const [index, row] of receipts.entries()) {
    const pin = index ? pinned : initial;
    const proof = row.details;
    required(row.phase === (index ? 'ROLLBACK_STARTED' : 'SERVICES_DRAINED') &&
      proof?.format === 'sabalan-protected-configuration/v1' && proof.releaseId === releaseId &&
      proof.targetCommit === targetCommit && proof.generation === pin.generation &&
      proof.recoveryReference === pin.recoveryReference && digest(proof.checkpointReference) &&
      proof.checkpointReference === receipts[0].details.checkpointReference &&
      proof.checkpointReference !== initial.recoveryReference && proof.checkpointReference !== pinned.recoveryReference);
  }
  return receipts[0]?.details.checkpointReference;
}

async function deploymentRegistry(context, work, scope) {
  const runtime = scope.authority;
  const { repository, sessionPath, deploymentId, releaseId, targetCommit, phase } = context;
  const reports = path.dirname(sessionPath);
  const { action } = context;
  const command = commandFor(context, runtime);
  required(repository === '/opt/sabalanerp' && reports === runtime.reports &&
    sessionPath === path.join(reports, 'active-deployment-session.json') &&
    /^[a-f0-9]{40}$/.test(targetCommit));
  const { registry, recovery, store } = runtime;
  const lock = scope.lock;
  const state = configurationState(reports);
  const pinned = state.current();
  required(pinned, 'BIOMETRIC_CURRENT_GENERATION_REQUIRED');
  const session = privateDocument(sessionPath, 0o600, 1024 * 1024);
  const cut = { deploymentId, releaseId, targetCommit, phase };
  required(session.bootstrap === false && digest(session.leaseToken) &&
    Object.entries(cut).every(([key, value]) => session[key] === value));
  const journal = path.join(reports, 'active-deployment.jsonl');
  let live = true;
  let admitted;
  async function guard() {
    required(live && scope.live && process.pid === scope.pid && owners.getStore() === scope &&
      recovery.biometricHostIdentity() === lock &&
      isDeepStrictEqual(privateDocument(sessionPath, 0o600, 1024 * 1024), session) &&
      isDeepStrictEqual(state.current(), pinned) && await runtime.assertOwnership() === true);
    const active = await store.findActive();
    required(active && Object.entries(cut).every(([key, value]) => active[key] === value) &&
      active.owner === session.owner && active.leaseToken === session.leaseToken &&
      active.leaseExpiresAt.getTime() > Date.now() + 30000);
    const stat = fs.lstatSync(journal);
    required(stat.isFile() && stat.uid === 0 && stat.nlink === 1 && !(stat.mode & 0o077) &&
      fs.realpathSync(journal) === journal);
    const entries = await runtime.validateDeploymentHostJournal(journal);
    required(entries[0]?.event === 'deployment-prepared' && (command === 'verify-enrollment' ?
      runtime.command === command && phase === 'GATES_PASSED' && action === 'checkpoint' &&
      !Object.hasOwn(entries[0].details, 'protectedConfigurationRequired') &&
      !Object.hasOwn(entries[0].details, 'protectedConfiguration') :
      entries[0].details?.protectedConfigurationRequired === true) &&
      entries.every(row => row.deploymentId === deploymentId) && entries.at(-1)?.phase === phase);
    required(live && scope.live && owners.getStore() === scope && recovery.biometricHostIdentity() === lock);
    if (admitted) validProof(admitted, runtime, pinned.recoveryReference);
    return entries;
  }
  try {
    const entries = await guard();
    const heartbeat = entries.at(-1);
    required(heartbeat.event === 'lease-heartbeat' && Date.parse(heartbeat.details.leaseExpiresAt) > Date.now() &&
      runtime.releaseId === releaseId && runtime.deploymentId === deploymentId);
    let checkpoint = checkCut(command, cut, action, entries, pinned);
    admitted = structuredClone(await runtime.readVerifiedCarrierProof());
    validProof(admitted, runtime, pinned.recoveryReference);
    const owner = biometricOwner({
      reports, deploymentId, releaseId, leaseToken: session.leaseToken, store,
      actor: runtime.actor, operationId: runtime.operationId, baseJson: runtime.baseJson,
      assertOwnership: async () => { await guard(); return true; },
      verifiedStorage: () => runtime.verifiedStorage(), checkpointStorage: runtime.checkpointStorage,
      inspectFleet: () => runtime.inspectFleet(),
    });
    const adapter = await recovery.createBiometricRecoveryAdapter({
      ...await owner.biometricCustody(), actor: owner.actor, operationId: owner.operationId, releaseId,
      action, baseJson: owner.baseJson,
      assertControllerOwnership: owner.assertOwnership, assertFirstInstallation: async () => false,
      sealPreparation: async () => false,
    });
    required(adapter.generation === pinned.generation && adapter.recoveryReference === pinned.recoveryReference);
    const base = registry.parseRegistryBase(owner.baseJson);
    async function check() {
      await adapter.assertOwnership();
      const {expectedIds, rows} = await owner.inspectFleet();
      verifyBiometricFleet(registry, base, expectedIds, rows);
      required(rows.every(row => admitted.images.includes(row.Image)));
      const bytes = await readBack(adapter, pinned.recoveryReference);
      const saved = JSON.parse(bytes.toString('utf8'));
      required(snapshot(saved.base, saved.entries).equals(bytes) && isDeepStrictEqual(saved.base, base) &&
        isDeepStrictEqual(saved.entries, registry.readRegistry(registrySource, base, true)));
      await adapter.assertOwnership();
    }
    await check();
    let sealed;
    let verified;
    let completed = false;
    const lease = {
      ...adapter, baseJson: owner.baseJson, inspectFleet: owner.inspectFleet,
      async audit(event) {
        const accepted = await adapter.audit(event);
        if (event.result === 'completed') {
          completed = true;
          if (action === 'checkpoint') checkpoint = event.reference;
          else required(event.reference === pinned.recoveryReference);
        }
        return accepted;
      },
      async evidence() {
        required(completed);
        const evidence = await adapter.evidence();
        required(digest(evidence.journalAnchor) && evidence.generation === pinned.generation &&
          evidence.recoveryReference === pinned.recoveryReference);
        if (!sealed) {
          required(await runtime.sealBiometricEvidence(structuredClone(evidence)) === true);
          sealed = structuredClone(evidence);
        }
        required(isDeepStrictEqual(sealed, evidence));
        await adapter.assertOwnership();
        return evidence;
      },
      async currentBiometricReference() {
        const ref = await adapter.currentBiometricReference();
        required(ref === pinned.recoveryReference && isDeepStrictEqual(state.current(), pinned));
        return ref;
      },
      async verifyBiometricAdmission(binding) {
        await guard();
        if (binding === undefined) return structuredClone(admitted);
        required(command !== 'unchanged' && sealed && digest(checkpoint) && checkpoint !== pinned.recoveryReference &&
          isDeepStrictEqual(binding, { ...cut, checkpointReference: checkpoint, ...pinned }));
        // An independent issuer needs the fresh ciphertext reference to locate its evidence.
        // Its verifier reads the signed decision through a separate trusted channel.
        if (!verified && runtime.requestDeploymentReview) await runtime.requestDeploymentReview(structuredClone(binding));
        // No requested fields are supplied to the verifier or merged into its result.
        const proof = structuredClone(await runtime.readVerifiedDeploymentProof());
        validProof(proof, runtime, pinned.recoveryReference);
        required(isDeepStrictEqual(proof.deployment, binding) && isDeepStrictEqual(proof.images, admitted.images) &&
          (!verified || isDeepStrictEqual(verified, proof)));
        await guard();
        validProof(proof, runtime, pinned.recoveryReference);
        verified = proof;
        return structuredClone(proof);
      },
    };
    const result = await work({ lease: Object.freeze(lease), registry });
    required(sealed && isDeepStrictEqual(result, sealed) && isDeepStrictEqual(await adapter.evidence(), sealed));
    await check();
    if (command !== 'unchanged') {
      required(verified && isDeepStrictEqual(await runtime.readVerifiedDeploymentProof(), verified));
      validProof(verified, runtime, pinned.recoveryReference);
    }
    // The shared consumer appends only after this scope returns. The outer
    // host owner verifies that append while the original FD and lease are live.
    required(isDeepStrictEqual(await guard(), entries));
    return result;
  } finally { live = false; }
}

export async function withDeploymentRegistry(context, work) {
  const scope = owners.getStore();
  required(scope?.live, 'BIOMETRIC_INDEPENDENT_VERIFIER_REQUIRED');
  required(!scope.entered, 'BIOMETRIC_DEPLOYMENT_SCOPE_REUSED');
  scope.entered = true;
  try { return await deploymentRegistry(context, work, scope); }
  catch { throw new Error('BIOMETRIC_DEPLOYMENT_REGISTRY_UNPROVEN'); }
}

function freezeOverlay(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeOverlay(child);
    Object.freeze(value);
  }
  return value;
}

export async function withVerifiedBiometricCompose(request, work) {
  required(typeof work === 'function' && !owners.getStore(), 'BIOMETRIC_COMPOSE_SCOPE_INVALID');
  // A directory alone never authorizes enrollment or an automatic downgrade.
  required(request && ![request.composeAction, request.command, request.action].includes('initialize'),
    'BIOMETRIC_INITIAL_INSTALLATION_UNAVAILABLE');
  return withComposeOwner(Object.freeze({...request}), async ({lease, registry, image, effectiveBaseJson, finish}) =>
    withBiometricCarriers(lease, registry, async () => {
      let rendered = false;
      let live = true;
      const assertOwnership = async () => {
        required(live && await lease.assertOwnership() === true && live);
        return true;
      };
      const overlay = async (selected, baseJson) => {
        await assertOwnership();
        required(!rendered && selected === image && typeof baseJson === 'string' &&
          isDeepStrictEqual(registry.parseRegistryBase(baseJson), registry.parseRegistryBase(effectiveBaseJson)));
        const binding = freezeOverlay(biometricProductionOverlay(image, baseJson));
        rendered = true;
        return binding;
      };
      try {
        await assertOwnership();
        const result = await work(Object.freeze({overlay, assertOwnership}));
        required(rendered);
        await assertOwnership();
        finish();
        return result;
      } finally { live = false; }
    }));
}
