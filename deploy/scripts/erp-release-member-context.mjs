import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { enrolledCut, enrollmentWorker } from './erp-enrolled-cut.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';
import { workerStageLocator } from './erp-worker-recovery-index.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const failure = () => new Error('ERP_RELEASE_MEMBER_UNPROVEN');
function check(ok) { if (!ok) throw failure(); }

function event(rows, name) {
  const matches = rows.filter(row => row.event === name);
  check(matches.length === 1);
  return matches[0];
}

// Only the private release owner supplies installationHistoryReader and
// admissionHistoryVerifier. Signed history identifies bytes, never a live grant.
export function archivedPin({ read, verifier, context, staged, receipt, inventory, inventorySha256, reference }) {
  const { rows, session, reports, pin } = context;
  const { deploymentId, releaseId, targetCommit } = session;
  const { operationId, stagedFleetSha256, recoveryReadySha256, recoveryHandoff } = staged;
  check([operationId, stagedFleetSha256, recoveryReadySha256, recoveryHandoff, reference].every(digest) &&
    operationId !== receipt.details.operationId);
  const cut = event(rows, 'biometric-installation-prepared');
  const closureSha256 = hash(event(rows, 'biometric-readers-drained').details);
  const maintenanceSha256 = session.maintenanceImages.planSha256;
  const phase = receipt.phase;
  const command = 'installation-stage';
  const decisions = [];
  let gate;
  verifier.current();
  for (const kind of ['installation-gate', 'installation-staged']) {
    const stem = operationId + '-' + kind;
    const raw = read(stem + '.json');
    const signed = read(stem + '.signed');
    const decision = verifier.verify(JSON.parse(signed));
    const p = decision.proof;
    const { format, kind: requestKind, operationId: requestId, ...b } = JSON.parse(raw);
    if (gate) {
      check(b.stagedFleetSha256 === stagedFleetSha256);
      delete b.stagedFleetSha256;
    }
    check(format === 'sabalan-biometric-review/v1' && requestKind === kind && requestId === operationId &&
      same(p.binding, b));
    check(decision.format === 'sabalan-biometric-independent/v1' && decision.approved === true &&
      decision.kind === kind && decision.requestSha256 === sha(raw) && p.operationId === operationId &&
      p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
      raw.equals(Buffer.from(JSON.stringify({ format: 'sabalan-biometric-review/v1', kind, operationId,
        ...b, ...(gate ? { stagedFleetSha256 } : {}) }) + '\n')));
    const { approvalSha256, heartbeat } = b;
    const request = { repository: '/opt/sabalanerp', sessionPath: path.join(reports, 'active-deployment-session.json'),
      phase, command, approvalSha256, maintenanceSha256, deploymentId, releaseId, targetCommit,
      heartbeat, installation: cut.hash };
    const index = rows.findIndex(row => row.hash === heartbeat);
    check(digest(approvalSha256) && digest(heartbeat) && index >= cut.sequence && index < receipt.sequence - 2 &&
      rows.slice(index, receipt.sequence - 1).every(row => row.phase === phase && row.event === 'lease-heartbeat') &&
      b.installationRequestSha256 === hash(Object.keys(request).sort().map(key => [key, request[key]])) &&
      b.reviewExpiresAt === Date.parse(rows[index].details.leaseExpiresAt) &&
      b.databaseOid === pin.databaseOid && b.systemIdentifier === pin.systemIdentifier &&
      b.workerReference === reference && b.closureSha256 === closureSha256 &&
      b.rollbackReleaseSetSha256 === inventory.rollbackReleaseSetSha256 && digest(b.rollbackReleaseSetSha256) &&
      ['command', 'phase', 'deploymentId', 'releaseId', 'targetCommit', 'installation', 'maintenanceSha256']
        .every(key => b[key] === request[key]) &&
      p.independentAdmission === approvalSha256 && p.closureSha256 === closureSha256 &&
      p.inventorySha256 === inventorySha256 && p.rollbackReleaseSetSha256 === b.rollbackReleaseSetSha256 &&
      p.recoveryReadySha256 === recoveryReadySha256 && p.recoveryHandoff === recoveryHandoff &&
      ['legacyCheckpoint', 'rollbackInventory', 'independentReadback'].every(key => p[key] === cut.details[key]) &&
      [p.validFrom, p.expiresAt].every(Number.isSafeInteger) && p.validFrom < p.expiresAt &&
      p.validFrom <= Date.parse(receipt.at) && p.expiresAt <= b.reviewExpiresAt);
    if (gate) check(same(gate.binding, b) && p.stagedFleetSha256 === stagedFleetSha256 && p.expiresAt <= gate.expiresAt);
    else gate = p;
    decisions.push(sha(signed));
  }
  verifier.current();
  const evidence = gate.readerRecovery;
  check(evidence.format === 'sabalan-biometric-reader-recovery/v1' && hash(evidence) === recoveryReadySha256 &&
    evidence.inventorySha256 === inventorySha256 && evidence.priorWorker === inventory.priorWorker &&
    evidence.previousBackend === inventory.previousBackend && evidence.rollbackInventory === gate.rollbackInventory &&
    evidence.rollbackReleaseSetSha256 === gate.rollbackReleaseSetSha256 &&
    evidence.publicationSha256 === inventory.publicationSha256 && same(evidence.readers, inventory.readers) &&
    ['deploymentId', 'releaseId', 'targetCommit', 'maintenanceSha256'].every(key => evidence[key] === inventory[key]) &&
    digest(evidence.workerDefinitionSha256) && enrollmentWorker(inventory, gate.validFrom).image === inventory.previousBackend);
  return { decisions, inventorySha256, definitionSha256: evidence.workerDefinitionSha256 };
}

// readEnrollment rechecks the live generation-one pointer, completion evidence
// (pointerEvidence with the same staged binding), mount and never-started IDs.
// workerStorage is the owner's guarded factory. Only open is exposed.
export async function withReleaseMemberContext({ context, readEnrollment, read, verifier, workerStorage }, consume) {
  let live = true;
  try {
    const { session, rows, assertOwnership } = context;
    const pid = process.pid;
    check(await assertOwnership() === true && typeof consume === 'function');
    validatePreservationJournal(rows);
    const head = rows.at(-1).hash;
    const sessionPin = hash(session);
    const receipt = event(rows, 'biometric-installation-completed');
    const { inventory, inventorySha256 } = event(rows, 'biometric-reader-inventory').details;
    const transitions = rows.filter(row => row.event === 'phase-transition' && row.sequence > receipt.sequence);
    check(session.phase === 'RELEASE_STARTED' && session.bootstrap === false && receipt.phase === 'MUTATION_STARTED' &&
      same(transitions.map(row => row.phase), ['MIGRATIONS_APPLIED', 'RELEASE_STARTED']) &&
      rows.every(row => row.deploymentId === session.deploymentId &&
        !['ROLLBACK_STARTED', 'TRAFFIC_OPENED', 'GATES_PASSED'].includes(row.phase)) &&
      hash(inventory) === inventorySha256 && inventory.carriers.length === 2);
    const locator = workerStageLocator(inventorySha256);
    const reference = locator.reference;
    let initial;
    const current = () => {
      check(live && process.pid === pid && context.session === session && context.rows === rows && hash(session) === sessionPin &&
        session.phase === 'RELEASE_STARTED' && rows.at(-1).hash === head &&
        rows.length > transitions[1].sequence && rows.slice(transitions[1].sequence).every(row =>
          row.phase === session.phase && row.event === 'lease-heartbeat') &&
        Date.parse(rows.at(-1).at) <= Date.now() &&
        Date.parse(rows.at(-1).details.leaseExpiresAt) > Date.now() + 30000);
      validatePreservationJournal(rows);
      locator.recheck();
    };
    const guard = async () => {
      try {
        current();
        check(await assertOwnership() === true);
        const { pointer, current: active, record, journalAnchor, staged, evidence } = await readEnrollment();
        // Historical validation only. Never hand a prior phase to the live owner.
        enrolledCut({ rows: rows.slice(0, receipt.sequence), session: { ...session, phase: receipt.phase },
          pointer, current: active, record, journalAnchor });
        check(evidence.writer === record.operationId && digest(evidence.localSha256) &&
          evidence.remoteSha256 === evidence.localSha256 && evidence.uploadSha256 === null &&
          evidence.linkedTemporary === false);
        const pin = archivedPin({ read, verifier, context, staged, receipt, inventory, inventorySha256, reference });
        const observed = { pin, enrollment: hash([pointer, active, record, journalAnchor, staged, evidence]) };
        if (initial) check(same(initial, observed));
        else initial = observed;
        check(await assertOwnership() === true);
        current();
        return true;
      } catch {
        live = false;
        throw failure();
      }
    };
    await guard();
    const storage = workerStorage(guard);
    check(typeof storage.open === 'function');
    const member = Object.freeze({ inventory, guard,
      storage: Object.freeze({ open(id, independent) {
        current();
        check(live && id === reference && typeof independent === 'boolean');
        return storage.open(id, independent);
      } }),
      async readVerifiedDefinitionPin() {
        await guard();
        return { inventorySha256, definitionSha256: initial.pin.definitionSha256 };
      },
    });
    await guard();
    check(await consume(member, reference) === undefined);
    await guard();
  } catch {
    throw failure();
  } finally {
    live = false;
  }
}
