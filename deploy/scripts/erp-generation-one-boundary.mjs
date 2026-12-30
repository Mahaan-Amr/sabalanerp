import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_GENERATION_ONE_BOUNDARY_MISMATCH');
function check(ok) { if (!ok) throw failure(); }

function instant(value) {
  const at = Date.parse(value);
  check(Number.isFinite(at) && new Date(at).toISOString() === value);
  return at;
}

// Both complete journals have already passed validateDeploymentHostJournal.
// Check the cut, not the freshness of the owner's current lease or signatures.
export function generationOneBoundary({rows, registry, current}) {
  try {
    const first = rows[0], {deploymentId, details} = first;
    check(first.event === 'deployment-prepared' && first.phase === 'PREFLIGHT' &&
      !Object.hasOwn(details, 'protectedConfigurationRequired') &&
      !Object.hasOwn(details, 'protectedConfiguration') &&
      !rows.some(row => row.event === 'protected-configuration-verified' ||
        row.event.startsWith('biometric-legacy-') || row.phase === 'ROLLBACK_STARTED' ||
        row.phase === 'TRAFFIC_OPENED'));
    for (const journal of [rows, registry]) {
      check(journal.every((row, i) => row.deploymentId === deploymentId && row.sequence === i + 1 &&
        digest(row.hash) && row.previousHash === (i ? journal[i - 1].hash : null) &&
        (!i || instant(journal[i - 1].at) <= instant(row.at))));
    }

    const phases = ['TRAFFIC_BLOCKED', 'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED',
      'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED'];
    const transitions = rows.filter(row => row.event === 'phase-transition');
    const start = transitions.findIndex(row => row.phase === phases[0]);
    check(start >= 0 && same(transitions.slice(start).map(row => row.phase), phases) &&
      !rows.slice(0, transitions[start].sequence - 1).some(row => phases.includes(row.phase)));
    const entries = rows.filter(row => row.event.startsWith('biometric-'));
    check(same(entries.map(row => row.event), ['biometric-reader-inventory', 'biometric-readers-drained',
      'biometric-installation-prepared', 'biometric-installation-completed']));
    const [inventory, drained, cut, receipt] = entries;
    check(rows[cut.sequence] === transitions[start + 4]);
    for (const row of rows.slice(cut.sequence + 1, receipt.sequence - 1)) {
      check(row.phase === 'MUTATION_STARTED' && row.event === 'lease-heartbeat' &&
        same(Object.keys(row.details), ['leaseExpiresAt']) && instant(row.at) < instant(row.details.leaseExpiresAt));
    }
    for (const [row, index] of [[inventory, 0], [drained, 0], [cut, 3], [receipt, 4]]) {
      const beat = rows[row.sequence - 2];
      check(row.phase === phases[index] && beat.phase === row.phase && beat.event === 'lease-heartbeat' &&
        beat.sequence > transitions[start + index].sequence && row.sequence < transitions[start + index + 1].sequence &&
        instant(row.at) < instant(beat.details.leaseExpiresAt));
    }
    const {releaseId, targetCommit, legacyCheckpoint, rollbackInventory, independentReadback} = cut.details;
    const {operationId, recoveryReference, journalAnchor, independentReadback: readback} = receipt.details;
    check(deploymentId === 'deploy-' + releaseId && typeof releaseId === 'string' && releaseId.length > 0 &&
      typeof targetCommit === 'string' && /^[a-f0-9]{40}$/.test(targetCommit) && [legacyCheckpoint, rollbackInventory, independentReadback,
        operationId, recoveryReference, journalAnchor, readback].every(digest) &&
      recoveryReference !== legacyCheckpoint && readback !== independentReadback &&
      same(cut.details, {format:'sabalan-biometric-installation/v1', releaseId, targetCommit,
        legacyCheckpoint, rollbackInventory, independentReadback}) &&
      same(current, {generation:1, recoveryReference}) &&
      same(receipt.details, {format:'sabalan-biometric-installation-completed/v1', releaseId, targetCommit,
        installation:cut.hash, operationId, generation:1, recoveryReference, journalAnchor, independentReadback:readback}));

    const readers = inventory.details.inventory, closure = drained.details;
    const maintenance = details.maintenanceImages;
    check(readers.format === 'sabalan-biometric-reader-inventory/v1' && readers.deploymentId === deploymentId &&
      readers.releaseId === releaseId && readers.targetCommit === targetCommit &&
      digest(maintenance.planSha256) && readers.maintenanceSha256 === maintenance.planSha256 &&
      maintenance.content.applicationCommit === targetCommit && readers.candidateBackend === maintenance.content.images.backend.image &&
      (!Object.hasOwn(details, 'rollbackRuntimeBackendImage') || readers.previousBackend === details.rollbackRuntimeBackendImage) &&
      readers.heartbeat === inventory.previousHash && closure.heartbeat === drained.previousHash &&
      inventory.details.inventorySha256 === createHash('sha256').update(JSON.stringify(readers)).digest('hex') &&
      closure.inventorySha256 === inventory.details.inventorySha256 && closure.rollbackInventory === rollbackInventory &&
      inventory.details.rollbackInventory === rollbackInventory &&
      [inventory.details.independentReadback, closure.independentReadback, closure.descendantClosureSha256,
        closure.sqlQuietSha256].every(digest) && inventory.details.independentReadback !== closure.independentReadback &&
      Array.isArray(readers.carriers) && Array.isArray(closure.terminalClaims) && closure.terminalClaims.length > 0 &&
      closure.terminalClaims.length === readers.carriers.length && closure.terminalClaims.every(digest) &&
      new Set(closure.terminalClaims).size === closure.terminalClaims.length);

    // Installation is the original operation, never a later verify or a
    // reconciliation. The prepared anchor and completion anchor are distinct.
    const actor = registry[0].details.actor;
    const common = {actor, operationId, releaseId, action:'initialize', previous:null};
    check(typeof actor === 'string' && actor.length > 0 &&
      same(registry.map(row => row.event), ['started','stored','prepared','completed']) &&
      registry.every((row, i) => row.phase === 'BIOMETRIC_REGISTRY' &&
        same(row.details, {...common, ...(i ? {reference:recoveryReference} : {}),
          ...(i === 1 ? {phase:'initial'} : {})})) &&
      registry[2].hash !== journalAnchor && registry[3].hash === journalAnchor &&
      instant(rows[receipt.sequence - 2].at) <= instant(registry[0].at) &&
      instant(registry[3].at) <= instant(receipt.at));

    // Each transition is bracketed by the prior heartbeat and the new
    // phase's first heartbeat. No intervening writes to the deployment log.
    let phase = 4, beats = 0;
    let expires = instant(rows[receipt.sequence - 2].details.leaseExpiresAt);
    for (const row of rows.slice(receipt.sequence)) {
      const at = instant(row.at);
      if (row.event === 'phase-transition') {
        phase++;
        check(beats > 0 && !Object.hasOwn(row, 'details') && at < expires && row.phase === phases[phase]);
        beats = 0;
      } else {
        check(row.event === 'lease-heartbeat' && row.phase === phases[phase] &&
          same(Object.keys(row.details), ['leaseExpiresAt']));
        const next = instant(row.details.leaseExpiresAt);
        const renewed = next - 1_200_000;
        check(instant(rows[row.sequence - 2].at) <= renewed && renewed < expires && renewed <= at && at < next);
        expires = next;
        beats++;
      }
    }
    check(phase === phases.length - 1 && beats > 0);
    return Object.freeze({receipt, cut, inventory});
  } catch {
    throw failure();
  }
}

// The host has already authenticated both signed decisions with review.read.
// Bind the final journal to those exact operations and the original four rows.
export function completedEnrollmentCheckpoint({registry, prefix, session, evidence, operation, binding, beat, now}) {
  try {
    const {deploymentId, releaseId, owner:actor, targetCommit, phase} = session;
    const {generation, recoveryReference} = evidence;
    check(prefix.length === 4 && registry.length === 7 && same(prefix, registry.slice(0, 4)) &&
      phase === 'GATES_PASSED' && generation === 1 && beat.phase === phase &&
      beat.event === 'lease-heartbeat' && beat.deploymentId === deploymentId &&
      Date.parse(beat.details.leaseExpiresAt) > now + 30000 &&
      prefix[3].details.reference === recoveryReference && prefix[3].details.actor === actor);
    const suffix = registry.slice(4);
    const operationId = suffix[0].details.operationId;
    const checkpointReference = suffix[1].details.reference;
    check(digest(operationId) && operationId !== prefix[0].details.operationId &&
      digest(checkpointReference) && checkpointReference !== recoveryReference &&
      same(suffix.map(row => row.event), ['started','stored','completed']));
    const details = {actor, operationId, releaseId, action:'checkpoint', previous:recoveryReference};
    let lower = Date.parse(beat.at);
    for (const [i, row] of suffix.entries()) {
      const at = Date.parse(row.at);
      check(row.deploymentId === deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
        row.sequence === i + 5 && row.previousHash === registry[i + 3].hash && digest(row.hash) &&
        lower <= at && at <= now && new Date(at).toISOString() === row.at &&
        same(row.details, {...details, ...(i ? {reference:checkpointReference} : {}),
          ...(i === 1 ? {phase:'current'} : {})}));
      lower = at;
    }
    const seal = {generation, recoveryReference, journalAnchor:suffix[2].hash};
    check(same(evidence, seal));
    check(operation === operationId && same(binding, {
      deploymentId, releaseId, targetCommit, phase, generation, recoveryReference, checkpointReference,
    }));
  } catch {
    throw failure();
  }
}
