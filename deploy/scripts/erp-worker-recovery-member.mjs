import { buildWorkerRecoveryDefinition } from './erp-worker-definition.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_WORKER_RECOVERY_MEMBER_UNPROVEN');
function requireMember(ok) {
  if (!ok) throw failure();
}

// Private owner dependencies only. The pin reader takes no candidate data:
// it must obtain both digests from independently authenticated custody.
// inventory is the original readerInventory snapshot, even after drain.
async function withMember(owner, operation) {
  try {
    const { storage, guard, inventory: source, readVerifiedDefinitionPin } = owner;
    const serialized = JSON.stringify(source);
    const inventory = JSON.parse(serialized);
    const { deploymentId, releaseId, targetCommit, previousBackend, priorWorker } = inventory;
    const workers = inventory.carriers.filter(row => row.service === 'backend');
    const worker = workers[0];
    requireMember(inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
      typeof deploymentId === 'string' && /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) &&
      typeof releaseId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(releaseId) &&
      typeof targetCommit === 'string' && /^[a-f0-9]{40}$/.test(targetCommit) &&
      workers.length === 1 && worker.status === 'running' && worker.health === 'healthy' &&
      typeof previousBackend === 'string' && /^sha256:[a-f0-9]{64}$/.test(previousBackend) &&
      worker.image === previousBackend && worker.activeClaimSha256 === priorWorker &&
      [worker.id, priorWorker, worker.instanceSha256, worker.lifetimeSha256, worker.mountsSha256].every(digest));
    const inventorySha256 = sha(serialized);
    let definitionSha256;
    async function check() {
      requireMember(await guard() === true);
      try {
        const pin = await readVerifiedDefinitionPin();
        requireMember(digest(pin.definitionSha256) && pin.inventorySha256 === inventorySha256);
        definitionSha256 ??= pin.definitionSha256;
        requireMember(pin.definitionSha256 === definitionSha256);
      } finally {
        requireMember(await guard() === true && JSON.stringify(source) === serialized);
      }
    }
    await check();
    const binding = Object.freeze({ format: 'sabalan-erp-worker-recovery/v1',
      deploymentId, releaseId, targetCommit, inventorySha256, containerId: worker.id,
      image: previousBackend, activeClaimSha256: priorWorker, definitionSha256 });

    async function guarded(work) {
      await check();
      try { return await work(); }
      finally { await check(); }
    }

    // Both reads use the local recipient. Equality does not attest a
    // remote custodian's decryption or the ability to recreate the Worker.
    async function read(reference, expected, consume) {
      requireMember(digest(reference));
      const buffers = [];
      try {
        for (const independent of [false, true]) {
          await guarded(async () => {
            const { binding: observed, bytes } = await storage.open(reference, independent);
            requireMember(Buffer.isBuffer(bytes));
            buffers.push(bytes);
            requireMember(isDeepStrictEqual(observed, binding) && bytes.length > 0 &&
              bytes.length <= 525000 && sha(bytes) === definitionSha256 &&
              (!expected || bytes.equals(expected)));
          });
        }
        requireMember(buffers[0].equals(buffers[1]));
        if (consume) await guarded(() => consume(buffers[0]));
      } finally {
        for (const bytes of buffers) bytes.fill(0);
      }
    }
    return await operation({ storage, binding, guarded, read });
  } catch {
    // Never propagate parser, storage, assertion or consumer diagnostics.
    throw failure();
  }
}

// The caller owns and clears the input. biometricStorage manages its private
// tmpfs workspace and the two encrypted copies. Only return the object key.
export async function saveWorkerRecoveryMember(owner, definition) {
  return saveAndVerify(owner, definition);
}

async function saveAndVerify(owner, definition, verifyRestoration) {
  requireMember(Buffer.isBuffer(definition) && definition.length > 0 && definition.length <= 525000);
  const bytes = Buffer.from(definition);
  try {
    return await withMember(owner, async ({ storage, binding, guarded, read }) => {
      requireMember(sha(bytes) === binding.definitionSha256);
      const reference = await guarded(() => storage.save(binding, bytes));
      await read(reference, bytes, verifyRestoration);
      return reference;
    });
  } finally {
    bytes.fill(0);
  }
}

// The owner supplies the pinned object key. The borrowed buffer is valid
// only for the duration of the private, in-memory consumer.
export async function readWorkerRecoveryMember(owner, reference, consume) {
  requireMember(typeof consume === 'function');
  await withMember(owner, ({ read }) => read(reference, null, consume));
}

// Capture from the live census only. The independently measured pin is
// authenticated by the installation owner and is never derived from bytes
// passed to saveWorkerRecoveryMember. The caller owns the source buffers.
export async function captureWorkerRecoveryMember(owner, observation, trusted) {
  let definition;
  try {
    requireMember(await owner.guard() === true);
    const pin = await owner.readVerifiedDefinitionPin();
    requireMember(digest(pin.definitionSha256) && pin.inventorySha256 === trusted.inventorySha256 &&
      pin.inventorySha256 === sha(JSON.stringify(owner.inventory)));
    definition = buildWorkerRecoveryDefinition({...observation, inventory: owner.inventory}, trusted);
    requireMember(definition.definitionSha256 === pin.definitionSha256 && await owner.guard() === true);
    // Use the borrowed, already decrypted copy before its buffers are
    // wiped. A second decrypt here would add lease cost without new evidence.
    const reference = await saveAndVerify(owner, definition.bytes, async bytes => {
      requireMember(typeof owner.checkRestoration === 'function');
      await owner.checkRestoration(bytes, observation, trusted);
    });
    requireMember(await owner.guard() === true);
    return reference;
  } catch {
    throw failure();
  } finally {
    definition?.bytes.fill(0);
  }
}
