import { createHash } from 'node:crypto';
import { readPreviousWorkerIdentity } from './erp-worker-definition.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = () => new Error('ERP_WORKER_INDEPENDENT_MEMBER_UNPROVEN');
function check(value) {
  if (!value) throw failure();
}

// Synchronous consumer inside withIndependentWorkerStage. The custodian owns
// the decrypted buffer and its cleanup. Neither pin comes from the member.
// No plaintext, identity, authorization or receipt leaves this comparison.
export function verifyIndependentWorkerMember(plaintext, inventory, facts) {
  try {
    check(Buffer.isBuffer(plaintext) && plaintext.length > 1 && plaintext.length <= 4096 + 525000);
    const offset = plaintext.indexOf(10);
    check(offset > 0 && offset < 4096 && offset + 1 < plaintext.length &&
      plaintext.length - offset - 1 <= 525000);

    const { binding, readerRecovery, inventorySha256, recoveryReadySha256 } = facts;
    check(facts.kind === 'installation-gate' && binding.command === 'installation-stage' &&
      binding.phase === 'MUTATION_STARTED' && binding.closureSha256 === facts.closureSha256 &&
      readerRecovery.format === 'sabalan-biometric-reader-recovery/v1' &&
      sha(JSON.stringify(readerRecovery)) === recoveryReadySha256 &&
      readerRecovery.inventorySha256 === inventorySha256 && sha(JSON.stringify(inventory)) === inventorySha256 &&
      readerRecovery.rollbackInventory === facts.rollbackInventory &&
      readerRecovery.previousBackend === inventory.previousBackend && readerRecovery.priorWorker === inventory.priorWorker &&
      ['deploymentId', 'releaseId', 'targetCommit', 'maintenanceSha256', 'rollbackReleaseSetSha256']
        .every(key => binding[key] === inventory[key] && readerRecovery[key] === inventory[key]));

    const definitionSha256 = readerRecovery.workerDefinitionSha256;
    const definition = plaintext.subarray(offset + 1);
    const previous = readPreviousWorkerIdentity(definition, inventory, {inventorySha256, definitionSha256});
    // The header identifies the installation. The inner releaseId and commit
    // identify the previous Worker. Preserve the writer's exact order and LF.
    const expected = {
      format: 'sabalan-erp-worker-recovery/v1',
      deploymentId: binding.deploymentId, releaseId: binding.releaseId, targetCommit: binding.targetCommit,
      inventorySha256, containerId: previous.containerId, image: previous.backendImage,
      activeClaimSha256: inventory.priorWorker, definitionSha256,
    };
    check(plaintext.subarray(0, offset + 1).equals(Buffer.from(JSON.stringify(expected) + '\n')));
  } catch {
    throw failure();
  }
}
