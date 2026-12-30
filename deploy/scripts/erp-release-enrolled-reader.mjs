import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { verifyBiometricFleet } from './biometric-registry-binding.mjs';
import { digest } from './biometric-registry-state.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_RELEASE_ENROLLED_READER_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Only the live owner supplies the validated journal, the original generation_one
// digest and the (fleet digest, Worker ID) retained by _migrated_census.
// The two synchronous comparisons are private functions of biometric-registry-host.
// No discovery, history replay under a different phase, or launch authority.
export function verifyReleaseEnrolledReader({
  session, rows, census, enrolledId, stagedFleetSha256, enrolledCutSha256,
  registry, base, checkCreatedIdentity, preservedReaderMounts,
}) {
  try {
    check(session.phase === 'RELEASE_STARTED' && session.bootstrap === false &&
      session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only' &&
      [enrolledId, stagedFleetSha256, enrolledCutSha256].every(digest) &&
      rows[0].event === 'deployment-prepared' &&
      same(rows[0].details.maintenanceImages, session.maintenanceImages) &&
      rows.every(row => row.deploymentId === session.deploymentId) &&
      rows.at(-1).phase === session.phase && rows.at(-1).event === 'lease-heartbeat');

    function entry(event, phase) {
      const matches = rows.filter(row => row.event === event);
      check(matches.length === 1 && matches[0].phase === phase);
      return matches[0];
    }
    const inventoryEntry = entry('biometric-reader-inventory', 'TRAFFIC_BLOCKED');
    const prepared = entry('biometric-installation-prepared', 'REMOTE_CHECKPOINT_VERIFIED');
    const completed = entry('biometric-installation-completed', 'MUTATION_STARTED');
    const transitions = rows.filter(row => row.event === 'phase-transition').slice(-3);
    check(same(transitions.map(row => row.phase), ['MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED']) &&
      inventoryEntry.sequence < prepared.sequence && prepared.sequence < transitions[0].sequence &&
      transitions[0].sequence < completed.sequence && completed.sequence < transitions[1].sequence);
    const receipt = completed.details;
    check(receipt.format === 'sabalan-biometric-installation-completed/v1' && receipt.generation === 1 &&
      receipt.installation === prepared.hash && digest(completed.hash) && digest(receipt.recoveryReference) &&
      receipt.recoveryReference !== prepared.details.legacyCheckpoint &&
      hash([stagedFleetSha256, completed.hash, receipt.recoveryReference]) === enrolledCutSha256);

    const {inventory, inventorySha256} = inventoryEntry.details;
    check(inventory.format === 'sabalan-biometric-reader-inventory/v1' && hash(inventory) === inventorySha256 &&
      inventory.deploymentId === session.deploymentId && inventory.maintenanceSha256 === session.maintenanceImages.planSha256 &&
      [inventory, prepared.details, receipt].every(value =>
        value.releaseId === session.releaseId && value.targetCommit === session.targetCommit) &&
      inventory.previousBackend === session.rollbackReleaseSet.backend &&
      inventory.candidateBackend === session.controlImage && inventory.previousBackend !== inventory.candidateBackend &&
      inventory.carriers.length === 2 && census.length === 2);
    const worker = enrollmentWorker(inventory, Date.parse(completed.at));
    check(checkCreatedIdentity(census, stagedFleetSha256) === undefined);
    const remaining = new Map(inventory.carriers.map(old => [old.service, old]));
    for (const row of census) {
      const labels = row.Config.Labels;
      const service = labels['com.docker.compose.service'];
      const old = remaining.get(service);
      check(old && remaining.delete(service) && inventory.carriers.every(item => item.id !== row.Id) &&
        row.Name === '/sabalanerp-' + service + '-1' && row.Image === old.image && row.Config.Image === old.image &&
        preservedReaderMounts(row, old, true) === undefined);
      if (service === 'backend') {
        check(row.Id === enrolledId && row.Image === worker.image &&
          labels['io.sabalan.performance.source-commit'] === worker.commit &&
          !Object.hasOwn(labels, 'io.sabalan.browser.build-id') &&
          same(row.Config.Env.filter(line => line.startsWith('APP_COMMIT=')), ['APP_COMMIT=' + worker.commit]));
      } else {
        check(inventory.readers.some(reader => reader.service === service && reader.image === row.Image &&
          reader.buildId === labels['io.sabalan.browser.build-id']) &&
          same(row.Config.Env.filter(line => line.startsWith('ERP_API_WORKER_SHA256=')),
            ['ERP_API_WORKER_SHA256=' + inventory.priorWorker]));
      }
    }
    check(!remaining.size);
    verifyBiometricFleet(registry, base, census.map(row => row.Id), census);
    return enrolledId;
  } catch {
    throw failure();
  }
}
