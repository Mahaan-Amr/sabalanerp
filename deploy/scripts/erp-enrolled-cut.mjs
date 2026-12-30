import { isDeepStrictEqual as same } from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function requireMatch(ok) {
  if (!ok) throw new Error('BIOMETRIC_ENROLLED_CUT_MISMATCH');
}

// The caller owns the live lease, validated host journal, signed review and
// registry seal checks. This only joins their snapshots at generation one.
export function enrolledCut({ rows, session, pointer, current, record, journalAnchor }) {
  const { deploymentId, releaseId, targetCommit, phase, maintenanceImages } = session;
  const first = rows[0];
  requireMatch(session.bootstrap === false && phase === 'MUTATION_STARTED' &&
    typeof deploymentId === 'string' && deploymentId && typeof releaseId === 'string' && releaseId &&
    typeof targetCommit === 'string' && /^[a-f0-9]{40}$/.test(targetCommit) &&
    first?.event === 'deployment-prepared' && first.details &&
    !Object.hasOwn(first.details, 'protectedConfigurationRequired') &&
    !Object.hasOwn(first.details, 'protectedConfiguration') &&
    same(first.details.maintenanceImages, maintenanceImages) &&
    maintenanceImages?.content?.applicationCommit === targetCommit &&
    maintenanceImages.content.images.backend.image === session.controlImage &&
    rows.at(-1).phase === phase);

  const prepared = 'biometric-installation-prepared';
  const completed = 'biometric-installation-completed';
  // Hash authenticity is checked by validateDeploymentHostJournal upstream.
  requireMatch(rows.every((row, i) => row.deploymentId === deploymentId &&
    row.sequence === i + 1 && digest(row.hash) && row.previousHash === (i ? rows[i - 1].hash : null) &&
    !['ROLLBACK_STARTED', 'TRAFFIC_OPENED', 'RELEASE_STARTED'].includes(row.phase) &&
    row.event !== 'protected-configuration-verified' &&
    (!row.event.startsWith('biometric-installation-') || [prepared, completed].includes(row.event))));
  const transitions = rows.filter(row => row.event === 'phase-transition').slice(-5);
  requireMatch(same(transitions.map(row => row.phase), ['TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
    'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED']));

  function historicalEntry(event, index) {
    const matches = rows.filter(row => row.event === event);
    requireMatch(matches.length === 1);
    const [row] = matches;
    const beat = rows[row.sequence - 2];
    const at = Date.parse(row.at);
    requireMatch(row.phase === transitions[index].phase &&
      beat?.sequence > transitions[index].sequence && beat.event === 'lease-heartbeat' &&
      beat.phase === row.phase && (!transitions[index + 1] || row.sequence < transitions[index + 1].sequence) &&
      Date.parse(beat.at) <= at && at < Date.parse(beat.details.leaseExpiresAt));
    return row;
  }

  const inventory = historicalEntry('biometric-reader-inventory', 0);
  const drained = historicalEntry('biometric-readers-drained', 0);
  const cut = historicalEntry(prepared, 3);
  const receipt = historicalEntry(completed, 4);
  const { legacyCheckpoint, rollbackInventory, independentReadback } = cut.details;
  const readers = inventory.details.inventory;
  requireMatch(inventory.sequence < drained.sequence &&
    readers.format === 'sabalan-biometric-reader-inventory/v1' && readers.heartbeat === inventory.previousHash &&
    readers.deploymentId === deploymentId && readers.releaseId === releaseId && readers.targetCommit === targetCommit &&
    digest(maintenanceImages.planSha256) && readers.maintenanceSha256 === maintenanceImages.planSha256 &&
    readers.previousBackend === session.rollbackReleaseSet.backend && readers.candidateBackend === session.controlImage &&
    digest(inventory.details.inventorySha256) && inventory.details.inventorySha256 === drained.details.inventorySha256 &&
    drained.details.heartbeat === drained.previousHash &&
    inventory.details.rollbackInventory === rollbackInventory && drained.details.rollbackInventory === rollbackInventory &&
    [legacyCheckpoint, rollbackInventory, independentReadback].every(digest) &&
    same(cut.details, { format: 'sabalan-biometric-installation/v1', releaseId, targetCommit,
      legacyCheckpoint, rollbackInventory, independentReadback }));

  // The preparation anchor belongs to the prepared registry entry. The
  // completion anchor comes from the separately checked completed entry.
  const { operationId, reference: recoveryReference } = record;
  const readback = receipt.details.independentReadback;
  const pin = { generation: 1, recoveryReference };
  requireMatch([operationId, recoveryReference, record.journalAnchor, journalAnchor, readback].every(digest) &&
    record.generation === 1 && record.previous === null && record.journalAnchor !== journalAnchor &&
    recoveryReference !== legacyCheckpoint && readback !== independentReadback &&
    same(receipt.details, { format: 'sabalan-biometric-installation-completed/v1', releaseId, targetCommit,
      installation: cut.hash, operationId, ...pin, journalAnchor, independentReadback: readback }) &&
    pointer?.pending === null && same(pointer.value, pin) && same(current, pin));
  return Object.freeze({ legacyCheckpoint, ...pin });
}
