import { lstatSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { registrySource, verifyBiometricFleet } from './biometric-registry-binding.mjs';
import { biometricOwner } from './biometric-registry-controller.mjs';
import { isInstallationOwner } from './biometric-registry-host.mjs';
import { readBack, snapshot } from './biometric-registry-checkpoint.mjs';

const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const installations = new WeakSet();
function requireSafe(value) {
  if (!value) throw new Error('Protected biometric operation refused');
}

async function protect(lease, phase, bytes, previous) {
  // Encryption, retention and independent storage stay with the protected checkpoint owner.
  const ref = await lease.saveEncrypted(phase, Buffer.from(bytes));
  requireSafe(safeId(ref) && ref !== previous && ref !== lease.recoveryReference);
  await readBack(lease, ref, bytes);
  return ref;
}

// The operations bundle supplies the pinned compiled biometricWorkstationRegistry module.
// Authority and inventory come only from the controller, never from installer JSON.
export async function runBiometricOperation(controller, registry, action, request = {}) {
  try {
    requireSafe(process.platform === 'linux' && ['initialize', 'check', 'add', 'checkpoint', 'verify', 'restore'].includes(action));
    const registration = action === 'check' || action === 'add';
    const id = registration ? request.workstationId : undefined;
    const transportId = registration ? request.transportKeyId : undefined;
    requireSafe(!registration || (safeId(id) && safeId(transportId)));
    return await controller.withProtectedLease(action, id, async lease => {
      if (action === 'initialize') requireSafe(installations.has(lease));
      const { actor, releaseId, operationId } = lease;
      requireSafe([actor, releaseId, operationId].every(safeId));
      const audit = async (result, reference) => requireSafe(await lease.audit({
        actor, releaseId, operationId, action, workstationId: id, result, reference,
        at: new Date().toISOString(),
      }) === true);
      let publishing = false;
      let reference;
      await audit('started');
      try {
        const base = registry.parseRegistryBase(lease.baseJson);
        const committed = lease.recoveryReference;
        const initializing = action === 'initialize';
        if (initializing) requireSafe(committed === null && await lease.assertFirstInstallation() === true);
        else requireSafe(safeId(committed));
        let pinnedIds;
        const guard = async () => {
          const inventory = await lease.inspectFleet();
          verifyBiometricFleet(registry, base, inventory.expectedIds, inventory.rows);
          const ids = [...inventory.expectedIds].sort();
          if (pinnedIds) requireSafe(isDeepStrictEqual(pinnedIds, ids));
          pinnedIds = ids;
          requireSafe(await lease.assertOwnership() === true);
        };
        await guard();
        const missing = (initializing || action === 'restore') &&
          !lstatSync(registrySource + '/workstations.json', { throwIfNoEntry: false });
        const current = registry.readRegistry(registrySource, base, !missing);
        const before = missing ? null : JSON.stringify(current);
        // A syntactically valid but truncated registry must never become the new baseline.
        let after, committedBytes;
        if (initializing) {
          requireSafe(missing);
          after = {};
          reference = await protect(lease, 'initial', snapshot(base, after));
        } else {
          committedBytes = await readBack(lease, committed);
          const saved = JSON.parse(committedBytes.toString('utf8'));
          requireSafe(snapshot(saved.base, saved.entries).equals(committedBytes) && isDeepStrictEqual(saved.base, base));
          if (action === 'restore') after = registry.parseRegistrySnapshot(JSON.stringify(saved.entries), base);
          else requireSafe(isDeepStrictEqual(saved.entries, current));
        }
        if (registration) {
          requireSafe(Buffer.isBuffer(request.input) && request.input.length <= 8192);
          const input = request.input.toString('utf8');
          const incoming = registry.parseRegistrySnapshot(input, { ...base, ...current });
          requireSafe(Object.keys(incoming).length === 1 && Object.hasOwn(incoming, id) &&
            incoming[id].activeTransportKeyId === transportId);
          after = { ...current, ...incoming };
          registry.parseRegistrySnapshot(JSON.stringify(after), base);
        }
        if (action === 'add' || action === 'checkpoint') {
          // Preserve the original member bytes even when equivalent base keys changed order.
          reference = await protect(lease, 'current', committedBytes);
          if (action === 'add') {
            await audit('protected', reference);
            reference = await protect(lease, 'proposed', snapshot(base, after), reference);
          }
        }
        if (action === 'verify' || action === 'restore') reference = committed;
        if (initializing || action === 'add' || action === 'restore') {
          await audit('prepared', reference);
          await guard();
          if (initializing) {
            await readBack(lease, reference, snapshot(base, {}));
            requireSafe(await lease.assertFirstInstallation() === true);
          }
          publishing = true;
          registry.publishRegistry(registrySource, base, before, JSON.stringify(after));
        }
        await guard();
        const observed = registry.readRegistry(registrySource, base, true);
        requireSafe(isDeepStrictEqual(observed, publishing ? after : current));
        await audit('completed', reference);
        return { operationId, reference };
      } catch {
        await audit(publishing ? 'reconcile' : 'blocked', reference);
        throw new Error('Biometric operation incomplete');
      }
    });
  } catch {
    // Includes parser, audit, lease and storage exceptions; none may cross the operator boundary.
    throw new Error('Biometric operation incomplete. Reconcile the protected journal before retrying.');
  }
}

// Bridge the shared lease to the pinned backend adapter. The controller supplies
// real custody and authorization, never a request-selected store or credential.
export async function runProtectedBiometricOperation(controller, registry, recovery, action, request = {}) {
  try {
    const bound = {
      async withProtectedLease(operation, workstationId, work) {
        return controller.withProtectedLease(operation, workstationId, async authority => {
          requireSafe(operation === action && (operation !== 'initialize' || isInstallationOwner(authority)));
          const owner = biometricOwner(authority);
          const adapter = await recovery.createBiometricRecoveryAdapter({
            ...await owner.biometricCustody(),
            actor: owner.actor, operationId: owner.operationId, releaseId: owner.releaseId,
            action: operation, workstationId, baseJson: owner.baseJson,
            assertFirstInstallation: () => owner.assertFirstInstallation(),
            assertControllerOwnership: () => owner.assertOwnership(),
            sealPreparation: evidence => owner.sealBiometricPreparation(evidence),
          });
          const current = owner.currentConfiguration();
          const matches = (current?.generation ?? 0) === adapter.generation &&
            (current?.recoveryReference ?? null) === adapter.recoveryReference;
          // A sealed publication can precede a crash before the pointer rename.
          // Only a private verification may finish that last step.
          requireSafe(matches || (operation === 'verify' && await authority.assertRecovery() === true));
          const lease = {
            ...adapter, baseJson: owner.baseJson,
            inspectFleet: () => owner.inspectFleet(),
            assertFirstInstallation: () => owner.assertFirstInstallation(),
          };
          if (operation === 'initialize') installations.add(lease);
          let result;
          try { result = await work(lease); }
          finally { installations.delete(lease); }
          const evidence = await adapter.evidence();
          await adapter.assertOwnership();
          await owner.commitBiometricEvidence(evidence);
          await adapter.assertOwnership();
          return { ...result, ...evidence };
        });
      },
    };
    if (action !== 'reconcile') return await runBiometricOperation(bound, registry, action, request);
    return await bound.withProtectedLease(action, undefined, async lease => {
      const inventory = await lease.inspectFleet();
      const base = registry.parseRegistryBase(lease.baseJson);
      verifyBiometricFleet(registry, base, inventory.expectedIds, inventory.rows);
      const result = await lease.reconcile();
      const observed = await lease.inspectFleet();
      verifyBiometricFleet(registry, base, inventory.expectedIds, observed.rows);
      requireSafe(isDeepStrictEqual([...inventory.expectedIds].sort(), [...observed.expectedIds].sort()));
      return result;
    });
  } catch {
    throw new Error('Protected biometric operation incomplete. Inspect the recovery journal.');
  }
}
