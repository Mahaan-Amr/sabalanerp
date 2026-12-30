import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { registrySource, registryTarget } from './biometric-registry-binding.mjs';
import { withReleaseWorkerRender } from './biometric-worker-candidate-render.mjs';
import { readWorkerRecoveryIndex, workerStageLocator } from './erp-worker-recovery-index.mjs';
import { verifyWorkerRollbackMember } from './erp-worker-rollback-compose.mjs';
import { withEnrolledWorkerRestore } from './erp-enrolled-worker-restore.mjs';
import { compareCandidateStaging } from './erp-worker-staging-compose.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = () => new Error('ERP_RELEASE_WORKER_STAGING_UNPROVEN');
function check(ok) {
  if (!ok) throw failure();
}

// The release owner supplies the archived enrollment reference and the same
// private Compose verifiers used for the previous worker. No Engine authority.
export async function withReleaseWorkerStaging({
  context, member, workerReference, image, verifyRollbackInput, verifyStagingInput, verifyReaderBase, verifyEnrolled, rollbackImage, volumes, composeVersion,
}, consume) {
  let staged, rendered, configHash, archive, enrolledHash, enrolledInput;
  try {
    const { session, rows, pin, assertOwnership } = context;
    check(session.phase === 'RELEASE_STARTED' && typeof consume === 'function' &&
      await assertOwnership() === true);
    const entries = rows.filter(row => row.event === 'biometric-reader-inventory');
    check(entries.length === 1 && entries[0].phase === 'TRAFFIC_BLOCKED');
    const { inventory, inventorySha256 } = entries[0].details;
    check(same(inventory, member.inventory) && sha(JSON.stringify(inventory)) === inventorySha256 &&
      image.Id === inventory.candidateBackend && image.Id === session.controlImage);
    const locator = workerStageLocator(inventorySha256);
    const guard = async () => {
      check(await assertOwnership() === true && await member.guard() === true &&
        session.phase === 'RELEASE_STARTED' && locator.reference === workerReference &&
        sha(JSON.stringify(member.inventory)) === inventorySha256 && same(inventory, member.inventory) &&
        image.Id === inventory.candidateBackend && image.Id === session.controlImage);
      locator.recheck();
      return true;
    };
    await guard();
    const owner = { inventory, guard, readVerifiedDefinitionPin: member.readVerifiedDefinitionPin,
      storage: Object.freeze({ open: member.storage.open.bind(member.storage) }) };
    const reference = await readWorkerRecoveryIndex(owner, async (bytes, previous) => {
      const prior = await verifyWorkerRollbackMember(owner, bytes, context, verifyRollbackInput,
        (input, service, id, lines) => {
          check(service === 'backend' && id === inventory.previousBackend);
          check(verifyReaderBase(lines) === undefined);
          check(!enrolledHash);
          enrolledHash = verifyStagingInput(input, service, id, lines);
          enrolledInput = Buffer.from(input);
          return enrolledHash;
        });
      check(same(prior, previous) && prior.backendImage === inventory.previousBackend);
      const original = JSON.parse(bytes.toString('utf8'));
      check(verifyReaderBase(original.config.Env) === undefined);
      const predecessors = inventory.carriers.filter(item => item.service === 'backend');
      check(predecessors.length === 1 && predecessors[0].id === prior.containerId);
      const worker = { predecessor: predecessors[0], role: 'standalone', buildId: null,
        image: image.Id, commit: session.targetCommit, command: original.config.Cmd, socket: pin.socketDirectory };
      const registry = { type: 'bind', source: registrySource, target: registryTarget, read_only: true,
        bind: { create_host_path: false, propagation: 'rprivate' } };
      // Compare the actual enrolled container before borrowing its name.
      // Keep only the non-environment fields for the candidate comparison.
      const {config, hostConfig, mounts, identity} = original;
      await guard();
      const definition = await owner.readVerifiedDefinitionPin();
      check(definition.inventorySha256 === inventorySha256 && Buffer.isBuffer(enrolledInput));
      withEnrolledWorkerRestore({bytes, inventory, pin:definition, previous, staging:enrolledInput,
        configHash:enrolledHash, image:rollbackImage, volumes, composeVersion}, (body, restored) => {
        check(restored.image === inventory.previousBackend && restored.configHash === enrolledHash &&
          verifyEnrolled({config, hostConfig, mounts, identity, registry}, enrolledHash, body) === undefined);
      });
      await guard();
      const {Env: _private, ...publicConfig} = config;
      archive = {config:publicConfig, hostConfig, mounts, identity, registry};
      await withReleaseWorkerRender({ ...context, assertOwnership: guard }, worker, image, prior, async service => {
        check(service.image === session.controlImage && same(service.group_add, original.hostConfig.GroupAdd) &&
          service.environment.SABALAN_DATABASE_TRANSPORT === 'native-postgres-v1' &&
          typeof service.environment.DATABASE_URL === 'string' && service.environment.DATABASE_URL.length > 0 &&
          original.config.Env.includes('DATABASE_URL=' + service.environment.DATABASE_URL));
        await compareCandidateStaging(service, image, original, registry, (input, name, id, lines) => {
          check(!staged && name === 'backend' && id === image.Id && id !== prior.backendImage);
          check(verifyReaderBase(lines) === undefined);
          rendered = sha(input);
          configHash = verifyStagingInput(input, name, id, lines);
          check(typeof configHash === 'string' && /^[a-f0-9]{64}$/.test(configHash) && sha(input) === rendered);
          // The renderer wipes its own buffer before the index finishes rechecking.
          staged = Buffer.from(input);
          return configHash;
        });
      });
    });
    await guard();
    check(reference === workerReference && Buffer.isBuffer(staged) && sha(staged) === rendered);
    try {
      check(await consume(staged, Object.freeze({ service: 'backend', image: image.Id, configHash }), archive) === undefined &&
        sha(staged) === rendered);
    } finally {
      staged.fill(0);
      await guard();
    }
  } catch {
    throw failure();
  } finally {
    enrolledInput?.fill(0);
    staged?.fill(0);
  }
}
