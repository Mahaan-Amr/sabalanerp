import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';

const entry = 'deploy/scripts/protected-configuration.mjs';
const runner = fileURLToPath(new URL('./protected-configuration.mjs', import.meta.url));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('BIOMETRIC_INSTALLATION_DRAIN_UNAVAILABLE');
function check(ok) { if (!ok) throw failure(); }

// Called only inside withInstallationOwner, after its recovery handoff.
// The host keeps the one-use admission, intent and closure checks. This
// comparison cannot set readiness, issue a decision or start a reader.
export async function verifyDrainExecutorIdentity({
  installationGate, gate, request, session, reports, rows, approval,
  readActiveApproval, readVerifiedRecoveryHandoff, verifiedInstallationFiles, recordedReaders,
}) {
  try {
    const { command, heartbeat, maintenanceSha256 } = request;
    const recovering = command === 'installation-drain-recover';
    const executing = command === 'installation-drain';
    check(executing || recovering || command === 'installation-drain-check' || command === 'installation-drained');
    const owner = gate.assertOwnership;
    const beat = rows.at(-1);
    const original = hash(approval);
    function live() {
      check(installationGate.getStore() === gate && gate.assertOwnership === owner &&
        gate.live && gate.ready && !gate.started && process.argv[1] === runner &&
        process.argv[2] === command && request.command === command && request.installation === null &&
        session.bootstrap === false && session.phase === 'TRAFFIC_BLOCKED' &&
        ['deploymentId', 'releaseId', 'targetCommit', 'phase'].every(key => session[key] === request[key]) &&
        digest(maintenanceSha256) && session.maintenanceImages.planSha256 === maintenanceSha256 &&
        rows.at(-1) === beat && beat.event === 'lease-heartbeat' && beat.phase === session.phase &&
        beat.deploymentId === session.deploymentId && digest(heartbeat) && beat.hash === heartbeat &&
        request.heartbeat === heartbeat && approval.heartbeat === heartbeat && hash(approval) === original &&
        Date.parse(beat.details.leaseExpiresAt) > Date.now() + 30000 && approval.expiresAt > Date.now() + 30000);
    }

    live();
    const current = await readActiveApproval();
    live();
    check(same(current, approval));
    const verified = await readVerifiedRecoveryHandoff();
    live();
    check(same(current, approval) && same(verified.request, request) &&
      current.independentAdmission === request.approvalSha256 &&
      verified.rollbackReleaseSetSha256 === current.rollbackReleaseSetSha256 &&
      verified.expiresAt === current.expiresAt && same(verified.manifest, current.manifest) &&
      verified.manifest.maintenanceSha256 === maintenanceSha256 &&
      // authenticatedHandoff hashes the manifest in the owner's role order.
      digest(current.recoveryHandoff) && verified.recoveryHandoff === current.recoveryHandoff &&
      digest(current.recoveryReadySha256) && verified.recoveryReadySha256 === current.recoveryReadySha256);

    const inventory = recordedReaders(rows, request, session, current);
    const installed = verifiedInstallationFiles(session, reports, rows, true).get(entry);
    check(digest(installed) && current.executorSha256 === installed);
    if (executing || recovering) {
      const evidence = current.readerRecovery;
      check(verified.manifest.earlyRecovery === installed && evidence.executorSha256 === installed &&
        hash(evidence) === current.recoveryReadySha256 && evidence.inventorySha256 === current.inventorySha256 &&
        evidence.rollbackReleaseSetSha256 === inventory.rollbackReleaseSetSha256 &&
        evidence.publicationSha256 === inventory.publicationSha256 && same(evidence.readers, inventory.readers));
    }
    if (recovering) {
      const [worker] = inventory.carriers;
      // A stopped API with its original Worker still live needs no rebind.
      // Keep the mixed-fleet prohibition when the Worker itself stopped.
      check(worker.service === 'backend' && Array.isArray(current.stopped) && current.stopped.length &&
        current.stopped.every(id => inventory.carriers.some(item => item.id === id)) &&
        (!current.stopped.includes(worker.id) ||
          (inventory.carriers.length === 1 && same(current.stopped, [worker.id]))));
    }
    check(await gate.assertOwnership() === true);
    live();
    return inventory;
  } catch {
    throw failure();
  }
}
