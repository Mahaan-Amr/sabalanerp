import { createHash } from 'node:crypto';
import { snapshot } from './biometric-registry-checkpoint.mjs';
import { readPreviousWorkerIdentity } from './erp-worker-definition.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = () => new Error('ERP_WORKER_INDEPENDENT_MEMBER_UNPROVEN');
function check(value) {
  if (!value) throw failure();
}

// Synchronous stage or recorded interruption check. The custodian owns
// the decrypted buffer and its cleanup. Neither pin comes from the member.
// No plaintext, identity, authorization or receipt leaves this comparison.
export function verifyIndependentWorkerMember(plaintext, inventory, facts) {
  try {
    check(Buffer.isBuffer(plaintext) && plaintext.length > 1 && plaintext.length <= 4096 + 525000);
    const offset = plaintext.indexOf(10);
    check(offset > 0 && offset < 4096 && offset + 1 < plaintext.length &&
      plaintext.length - offset - 1 <= 525000);

    const { binding, readerRecovery, inventorySha256, recoveryReadySha256 } = facts;
    const stage = ['installation-gate','installation-staged'].includes(facts.kind) &&
      binding.command === 'installation-stage' && binding.phase === 'MUTATION_STARTED';
    const returning = facts.kind === 'enrolled-return' && binding.command === 'enrolled-rollback-carriers' &&
      binding.action === 'return' && binding.generation === 1 &&
      ['MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'].includes(binding.phase) &&
      binding.definitionSha256 === readerRecovery.workerDefinitionSha256 &&
      binding.inventorySha256 === inventorySha256 && binding.workerReference !== binding.recoveryReference &&
      [facts.completionHash,binding.stageDecisionSha256,binding.stageOperationId,binding.workerReference,
        binding.recoveryReference,binding.journalAnchor].every(value=>typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
    const recorded = facts.kind === 'interruption' && binding.kind === facts.kind &&
      binding.command === 'inspect-installation' && binding.action === 'verify' &&
      binding.operationId === facts.operationId && binding.generation === 1 &&
      binding.interruption.status === 'committed' && binding.interruption.preparation.generation === 1 &&
      binding.recoveryReference === binding.interruption.preparation.reference &&
      binding.interruption.evidence.writer === binding.interruption.preparation.operationId &&
      binding.interruption.evidence.linkedTemporary === false &&
      [facts.completionHash, binding.workerReference, binding.recoveryReference, binding.journalAnchor]
        .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) &&
      binding.workerReference !== binding.recoveryReference;
    const early = facts.kind === 'early-return' && binding.command === 'early-rollback-carriers' &&
      binding.action === 'return' && binding.generation === 0 && binding.recoveryReference === null &&
      binding.journalAnchor === null && binding.definitionSha256 === readerRecovery.workerDefinitionSha256 &&
      binding.inventorySha256 === inventorySha256 &&
      [binding.stageDecisionSha256,binding.stageOperationId,binding.workerReference].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v));
    check((returning || ((early || stage || recorded) && binding.phase === 'MUTATION_STARTED')) &&
      binding.closureSha256 === facts.closureSha256 &&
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
    // Match the exact independently restored empty registry with the base
    // carried by the previous Worker. No station identities leave custody.
    const {config} = JSON.parse(definition.toString('utf8'));
    const key = 'BIOMETRIC_WORKSTATIONS_JSON=';
    const values = config.Env.filter(line => line.startsWith(key));
    check(values.length === 1 && !config.Env.some(line => line.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=')));
    const base = JSON.parse(values[0].slice(key.length));
    check(base && typeof base === 'object' && !Array.isArray(base) && Object.keys(base).length > 0);
    const initial = snapshot(base, {});
    try { check(sha(initial) === facts.initialMemberSha256); }
    finally { initial.fill(0); }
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
