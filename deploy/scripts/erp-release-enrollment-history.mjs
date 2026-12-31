import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { snapshot } from './biometric-registry-checkpoint.mjs';
import { digest } from './biometric-registry-state.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = () => new Error('ERP_RELEASE_ENROLLMENT_HISTORY_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

// Bind to the original owner's private readers. readHost uses the historical
// prefix only for inspectionInventory(inspectInstall), never for live ownership.
// withReleaseMemberContext checks the journal chain, enrolledCut and archivedPin.
export function readEnrollment(options) {
  return verifyEnrollment(options, false);
}

// Re-read the same signed evidence across replacement, independently of
// the live fleet census. Never use this observation to authorize staging.
export function readArchivedEnrollment(options) {
  return verifyEnrollment(options, true);
}

// Recovery can inspect the completed installation before a release starts.
// Keep both existing release readers restricted to RELEASE_STARTED.
export function readReturnEnrollment(options) {
  return verifyEnrollment(options, true, true);
}

async function verifyEnrollment({context, enrollment, readHost, readerClosure,
  installationRollbackPin, installationHistory, pointerEvidence}, archived, returning = false) {
  const {session, rows: active, pin, assertOwnership} = context;
  const phase = session.phase;
  async function guard() {
    check((phase === 'RELEASE_STARTED' || (returning && ['MUTATION_STARTED','MIGRATIONS_APPLIED','GATES_PASSED'].includes(phase))) &&
      await assertOwnership() === true && context.session === session && context.rows === active && session.phase === phase);
  }
  try {
    await guard();
    const receipts = active.filter(row => row.event === 'biometric-installation-completed');
    const cuts = active.filter(row => row.event === 'biometric-installation-prepared');
    const [receipt] = receipts, [cut] = cuts;
    check(receipts.length === 1 && cuts.length === 1 && receipt.phase === 'MUTATION_STARTED' &&
      cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' && receipt.details.installation === cut.hash &&
      receipt.details.generation === 1 && active[receipt.sequence - 1] === receipt);
    const rows = active.slice(0, receipt.sequence);
    const historical = {...session, phase:receipt.phase};
    const beat = rows.at(-2);
    check(beat.event === 'lease-heartbeat' && beat.phase === receipt.phase && beat.hash === receipt.previousHash);
    const {deploymentId, releaseId, targetCommit, owner:actor} = session;
    const rollbackReleaseSetSha256 = installationRollbackPin({
      targetCommit, maintenanceSha256:session.maintenanceImages.planSha256,
    }, historical, rows[0].details);
    const closureSha256 = readerClosure(rows, historical);

    // The host supplies fresh privateDocument, validated registry journal,
    // directory listings, published registry read and signed stage observation.
    const observed = await readHost({session:historical, rows});
    const {pointer, current, record, journal, journalBytes, reportNames, files, entries,
      initial, base, trust, localRoot, remoteRoot, sessionPath} = observed;
    await guard();
    const {reference, operationId} = record;
    const journalAnchor = receipt.details.journalAnchor;
    check(digest(operationId) && digest(reference) && digest(journalAnchor) &&
      operationId === receipt.details.operationId && reference === receipt.details.recoveryReference &&
      [pointer.dev, pointer.ino, pointer.ctime].every(value => typeof value === 'bigint') &&
      pointer.pending === null && same(pointer.value, current) &&
      same(current, {generation:1, recoveryReference:reference}) &&
      !reportNames.some(name => /^(protected-configuration\.current|biometric-registry\.prepared)\.json\./.test(name)) &&
      same(files, ['workstations.json']) && same(entries, {}));
    check(Buffer.isBuffer(journalBytes) && journalBytes.length <= 65536 &&
      journalBytes.equals(Buffer.from(journal.map(row => JSON.stringify(row) + '\n').join(''))) &&
      same(journal.map(row => row.event), ['started','stored','prepared','completed']) &&
      journal[1].details.phase === 'initial' && journal[3].hash === journalAnchor &&
      journal.every((row, i) => row.deploymentId === deploymentId && row.phase === 'BIOMETRIC_REGISTRY' &&
        row.details.action === 'initialize' && row.details.actor === actor && row.details.operationId === operationId &&
        row.details.releaseId === releaseId && row.details.previous === null && (!i || row.details.reference === reference)) &&
      same(record, {generation:1, previous:null, reference, journalAnchor:journal[2].hash, operationId}));

    const {staged} = initial;
    check(digest(staged.decision) && digest(staged.stagedFleetSha256) &&
      staged.stagedFleetSha256 === enrollment.stagedFleetSha256);
    let containers, images;
    if (archived) {
      check(initial.workerId === enrollment.enrolledId && initial.apiId !== initial.workerId &&
        initial.images.includes(session.rollbackReleaseSet.backend));
      ({containers, images} = initial);
    } else {
      const {expectedIds, rows:readers} = initial;
      check(readers.length === 2 && same(expectedIds, readers.map(row => row.Id)) &&
        readers.some(row => row.Id === enrollment.enrolledId && row.Image === session.rollbackReleaseSet.backend &&
          row.Config.Labels['com.docker.compose.service'] === 'backend'));
      containers = expectedIds;
      images = [...new Set(readers.map(row => row.Image))].sort();
    }
    // Preserve insertion order: installationHistory compares the original wire bytes.
    const challenge = {command:'initialize', action:'initialize', deploymentId, releaseId, targetCommit,
      phase:receipt.phase, generation:0, recoveryReference:null,
      leaseExpiresAt:Date.parse(beat.details.leaseExpiresAt), heartbeat:beat.hash, journalAnchor:null,
      images, containers, databaseOid:pin.databaseOid, systemIdentifier:pin.systemIdentifier,
      installation:cut.hash, closureSha256};
    trust.current();
    const history = installationHistory(remoteRoot, trust, challenge, rows, record, cut, sha(snapshot(base, {})));
    const evidence = pointerEvidence({local:localRoot, remote:remoteRoot, trust, challenge, rows, record,
      journalAnchor, history, linkedTemporary:false, staged, sessionPath, rollbackReleaseSetSha256});
    check(evidence.writer === operationId && evidence.requestSha256 === history.installation.requestSha256 &&
      evidence.linkedTemporary === false && digest(evidence.localSha256) &&
      evidence.remoteSha256 === evidence.localSha256 && evidence.uploadSha256 === null);
    trust.current();
    await guard();
    const again = await readHost({session:historical, rows});
    check(['pointer','current','record','journal','journalBytes','files','entries','initial','base',
      'localRoot','remoteRoot','sessionPath'].every(key => same(again[key], observed[key])) &&
      !again.reportNames.some(name => /^(protected-configuration\.current|biometric-registry\.prepared)\.json\./.test(name)));
    trust.current();
    await guard();
    // inspectGenerationOne returns bigint stat fields. Preserve them losslessly
    // in the member owner's JSON fingerprint, after comparing the raw snapshots.
    const identity = {...pointer, dev:String(pointer.dev), ino:String(pointer.ino), ctime:String(pointer.ctime)};
    return {pointer:identity, current, record, journalAnchor, staged, evidence};
  } catch {
    throw failure();
  }
}
