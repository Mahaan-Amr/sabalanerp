import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const failure = () => new Error('ERP_ENROLLMENT_ARCHIVED_READERS_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// The owner supplies the verified installation decision, the unique signed
// stage summary from inspectionInventory.history and the validated journal
// prefix ending at completion. Keep installationHistory, pointerEvidence
// and archivedPin on the same cut. No current fleet or lease is inferred.
export function archivedEnrollmentReaders({ rows, enrollment, staged, raw, decision }) {
  try {
    const receipt = rows.at(-1);
    const completed = receipt.details;
    const entries = rows.filter(row => row.event === 'biometric-reader-inventory');
    check(entries.length === 1 && entries[0].phase === 'TRAFFIC_BLOCKED' &&
      receipt.event === 'biometric-installation-completed' && receipt.phase === 'MUTATION_STARTED' &&
      completed.generation === 1 && receipt.sequence === rows.length &&
      [receipt.hash, completed.operationId, completed.recoveryReference, completed.installation,
        staged.operationId, staged.decision, staged.recoveryReadySha256, staged.recoveryHandoff,
        staged.stagedFleetSha256, enrollment.enrolledId].every(digest) &&
      staged.operationId !== completed.operationId && staged.stagedFleetSha256 === enrollment.stagedFleetSha256 &&
      hash([staged.stagedFleetSha256, receipt.hash, completed.recoveryReference]) === enrollment.enrolledCutSha256);

    check(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= 65536 &&
      decision.format === 'sabalan-biometric-independent/v1' && decision.kind === 'installation' &&
      decision.approved === true && decision.requestSha256 === sha(raw));
    const request = JSON.parse(raw.toString('utf8'));
    const proof = decision.proof;
    check(raw.equals(Buffer.from(JSON.stringify(request) + '\n')) &&
      request.format === 'sabalan-biometric-review/v1' && request.kind === decision.kind &&
      request.operationId === completed.operationId && request.installation === completed.installation &&
      request.command === 'initialize' && request.action === 'initialize' && request.phase === receipt.phase &&
      request.generation === 0 && request.recoveryReference === null && request.journalAnchor === null &&
      request.deploymentId === receipt.deploymentId && request.releaseId === completed.releaseId &&
      request.targetCommit === completed.targetCommit && proof.operationId === request.operationId &&
      proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
      proof.releaseId === request.releaseId && proof.installation === request.installation &&
      proof.closureSha256 === request.closureSha256 && proof.recoveryReadySha256 === staged.recoveryReadySha256);

    const { inventory, inventorySha256 } = entries[0].details;
    check(hash(inventory) === inventorySha256 && inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
      ['deploymentId', 'releaseId', 'targetCommit'].every(key => inventory[key] === request[key]) &&
      inventory.carriers.length === 2);
    const [worker, api] = inventory.carriers;
    const readers = inventory.readers.filter(row => row.service === api.service);
    check(worker.service === 'backend' && worker.image === inventory.previousBackend &&
      readers.length === 1 && readers[0].image === api.image &&
      typeof readers[0].buildId === 'string' && readers[0].buildId.length > 0 &&
      api.service === 'backend-api-' + sha(readers[0].buildId).slice(0, 48) &&
      worker.id !== api.id && inventory.carriers.every(row => digest(row.id) &&
        typeof row.image === 'string' && /^sha256:[a-f0-9]{64}$/.test(row.image)));
    const images = [...new Set([worker.image, api.image])].sort();
    const { containers } = request;
    check(same(request.images, images) && same(proof.images, images) &&
      Array.isArray(containers) && containers.length === 2 && containers[0] < containers[1] &&
      containers.every(id => digest(id) && id !== worker.id && id !== api.id));

    // The wire lists are sorted independently. Bind roles with the exact
    // checkCreatedIdentity tuples, including null for the standalone Worker.
    const matches = containers.filter(workerId => hash(containers.map(id => id === workerId
      ? [id, worker.service, worker.image, null]
      : [id, api.service, api.image, readers[0].buildId])) === staged.stagedFleetSha256);
    check(matches.length === 1 && matches[0] === enrollment.enrolledId);
    return Object.freeze({ containers: Object.freeze(containers), images: Object.freeze(images),
      workerId: matches[0], apiId: containers.find(id => id !== matches[0]) });
  } catch {
    throw failure();
  }
}
