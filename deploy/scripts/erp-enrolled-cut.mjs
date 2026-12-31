import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function requireMatch(ok) {
  if (!ok) throw new Error('BIOMETRIC_ENROLLED_CUT_MISMATCH');
}

// First enrollment installs only the registry bind. The already published
// releases must remain recoverable in their original slots. The separately
// pinned candidate belongs to the later database and release gates.
export function enrollmentWorker(inventory, observedAt = Date.now()) {
  const {previousBackend, candidateBackend, targetCommit} = inventory;
  requireMatch([previousBackend,candidateBackend].every(image => typeof image === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(image)) && /^[a-f0-9]{40}$/.test(targetCommit));
  if (previousBackend === candidateBackend) return Object.freeze({image: previousBackend, commit: targetCommit});
  requireMatch(targetCommit === '2d7e828aa4f31ae3e5ea460fe4f249852c259dbc');
  const legacy = 'erp_ffbb7220f199f82a1f3058664160b554';
  const active = 'erp_dbf58792210205f74ec668f4d7200245';
  const previous = 'sha256:9ed2e17d514d544c2ee895d38f4020bf719766900b2340342032ffd1e1a9dfe9';
  const current = 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13';
  requireMatch(inventory.publicationSha256 === '636020c4bf71e243b4eb19ea3695fdf1d6855357d1d0089505a7f19ce921cb78' &&
    inventory.rollbackBuildId === legacy && inventory.previousBackend === previous &&
    same(inventory.readers, [{service:'backend', buildId:legacy, image:previous},
      {service:'backend-api-' + createHash('sha256').update(active).digest('hex').slice(0,48), buildId:active, image:current}]) &&
    Number.isSafeInteger(observedAt) && observedAt >= Date.parse('2026-12-29T18:30:10.005Z') &&
    observedAt <= Date.now() && inventory.candidateBackend !== current);
  return Object.freeze({image: previous, commit: 'c7cc8358d2a742f1d1623508d14060eabdbc0585'});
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
