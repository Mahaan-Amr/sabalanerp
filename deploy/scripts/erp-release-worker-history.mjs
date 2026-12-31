import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';
import { workerStageLocator } from './erp-worker-recovery-index.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';

const repository = '/opt/sabalanerp';
const reports = repository + '/reports/deploy';
const steps = ['intent', 'removed', 'created'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const failure = () => new Error('ERP_RELEASE_WORKER_HISTORY_HOLD');
function check(ok) { if (!ok) throw failure(); }

function one(rows, event) {
  const found = rows.filter(row => row.event === event);
  check(found.length === 1);
  return found[0];
}

function timestamp(value) {
  const time = Date.parse(value);
  check(Number.isSafeInteger(time) && new Date(time).toISOString() === value);
  return time;
}

// Authenticate the recorded beat only in its original release segment.
// Later lease ownership is checked by the live owner, never inferred here.
function historicalBeat(rows, heartbeat, phase) {
  const transitions = rows.filter(row => row.event === 'phase-transition');
  const start = one(transitions.filter(row => row.phase === 'RELEASE_STARTED'), 'phase-transition');
  const tail = transitions.slice(transitions.indexOf(start));
  check(same(tail.map(row => row.phase), phase === 'RELEASE_STARTED' ?
    ['RELEASE_STARTED'] : phase==='GATES_PASSED' ? ['RELEASE_STARTED','GATES_PASSED'] :
      ['RELEASE_STARTED', 'ROLLBACK_STARTED']) &&
    transitions[transitions.indexOf(start) - 1]?.phase === 'MIGRATIONS_APPLIED');
  const beat = one(rows.filter(row => row.hash === heartbeat), 'lease-heartbeat');
  check(beat.sequence > start.sequence && beat.sequence < (tail[1]?.sequence ?? rows.length + 1));
  if(phase==='GATES_PASSED') check(rows.at(-3)===beat && rows.at(-2)===tail[1] &&
    rows.at(-1).event==='lease-heartbeat' && rows.at(-1).phase===phase);
  const prior = rows[start.sequence - 2];
  check(prior.event === 'lease-heartbeat' && prior.phase === 'MIGRATIONS_APPLIED' &&
    timestamp(prior.at) <= timestamp(start.at));
  let lower = timestamp(start.at), until = timestamp(prior.details.leaseExpiresAt);
  for (const row of rows.slice(start.sequence, beat.sequence)) {
    check(row.phase === start.phase && row.event === 'lease-heartbeat' &&
      same(Object.keys(row.details), ['leaseExpiresAt']));
    const at = timestamp(row.at);
    const expires = timestamp(row.details.leaseExpiresAt);
    const renewed = expires - 1_200_000;
    check(lower <= renewed && renewed < until && renewed <= at && at < expires);
    lower = at;
    until = expires;
  }
  check(lower <= Date.now());
}

// Same independent inputs as readReleaseWorkerRecord. Only the historical
// heartbeat and the returned container ID are learned from the private files.
// This is a prefix observation, not a census or evidence of current liveness.
export async function readReleaseWorkerHistory({ context, enrollment, identity, workerReference }) {
  try {
    const { rows, session, assertOwnership } = context;
    const { deploymentId, phase, controlImage } = session;
    const { enrolledId, stagedFleetSha256, enrolledCutSha256 } = enrollment;
    const { configHash } = identity;
    const pid = process.pid;
    check(process.platform === 'linux' && process.geteuid() === 0 && context.reports === reports &&
      ['RELEASE_STARTED', 'GATES_PASSED', 'ROLLBACK_STARTED'].includes(phase) && session.bootstrap === false &&
      /^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(deploymentId));
    assertProtectedLock(repository);
    const lock = fs.fstatSync(9, { bigint: true });
    check(await context.assertOwnership() === true);
    validatePreservationJournal(rows);
    const head = rows.at(-1);
    const transitions = rows.filter(row => row.event === 'phase-transition');
    const migrated = one(transitions.filter(row => row.phase === 'MIGRATIONS_APPLIED'), 'phase-transition');
    const sessionPin = hash(session);
    const journalPin = hash(rows);
    const completed = one(rows, 'biometric-installation-completed');
    const prepared = one(rows, 'biometric-installation-prepared');
    const { inventorySha256, inventory } = one(rows, 'biometric-reader-inventory').details;
    check(head.phase === phase && rows.every(row => row.deploymentId === deploymentId) &&
      [inventorySha256, workerReference, enrolledId, stagedFleetSha256, enrolledCutSha256, configHash,
        completed.hash, completed.details.recoveryReference].every(digest) &&
      prepared.sequence < completed.sequence && completed.sequence < migrated.sequence &&
      completed.phase === 'MUTATION_STARTED' && completed.details.generation === 1 &&
      prepared.phase === 'REMOTE_CHECKPOINT_VERIFIED' && completed.details.installation === prepared.hash &&
      hash([stagedFleetSha256, completed.hash, completed.details.recoveryReference]) === enrolledCutSha256 &&
      hash(inventory) === inventorySha256 && inventory.deploymentId === deploymentId &&
      inventory.maintenanceSha256 === session.maintenanceImages.planSha256 &&
      [inventory, completed.details].every(item => item.releaseId === session.releaseId &&
        item.targetCommit === session.targetCommit) &&
      inventory.previousBackend === session.rollbackReleaseSet.backend && inventory.candidateBackend === controlImage &&
      inventory.previousBackend !== controlImage && inventory.carriers.length === 2 &&
      inventory.carriers.every(old => digest(old.id) && old.id !== enrolledId) &&
      identity.service === 'backend' && identity.name === 'sabalanerp-backend-1' &&
      identity.image === controlImage && /^sha256:[a-f0-9]{64}$/.test(controlImage));
    const locator = workerStageLocator(inventorySha256);
    check(locator.reference === workerReference);
    const stem = 'release-worker-' + deploymentId + '-';
    const names = steps.map(step => stem + step + '.json');
    function boundary() {
      assertProtectedLock(repository);
      const fd = fs.fstatSync(9, { bigint: true });
      const root = fs.lstatSync(reports, { bigint: true });
      check(pid === process.pid && process.geteuid() === 0 && fd.dev === lock.dev && fd.ino === lock.ino &&
        root.isDirectory() && root.uid === 0n && !(root.mode & 0o022n) && fs.realpathSync(reports) === reports &&
        context.assertOwnership === assertOwnership && context.reports === reports &&
        hash(context.session) === sessionPin && hash(context.rows) === journalPin &&
        hash(rows) === journalPin && identity.configHash === configHash &&
        same([enrollment.enrolledId, enrollment.stagedFleetSha256, enrollment.enrolledCutSha256],
          [enrolledId, stagedFleetSha256, enrolledCutSha256]));
      locator.recheck();
      const files = fs.readdirSync(reports).filter(file => file.startsWith(stem)).sort();
      check(files.length > 0 && same(files, names.slice(0, files.length).sort()));
      return { dev: root.dev, ino: root.ino, files };
    }
    function scan() {
      const root = boundary();
      const pins = [];
      let heartbeat, createdId = null;
      for (let i = 0; i < root.files.length; i++) {
        const file = reports + '/' + names[i];
        const pin = () => {
          const s = fs.lstatSync(file, { bigint: true });
          check((s.mode & 0o7777n) === 0o400n);
          return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size];
        };
        const before = pin();
        const raw = readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 });
        const record = JSON.parse(raw);
        if (!i) {
          heartbeat = record.heartbeat;
          check(digest(heartbeat));
          historicalBeat(rows, heartbeat, phase);
        }
        const id = record.id;
        check(digest(id) && (i < 2 ? id === enrolledId :
          id !== enrolledId && inventory.carriers.every(old => old.id !== id)) &&
          raw.equals(Buffer.from(JSON.stringify({ deploymentId, heartbeat, inventorySha256, workerReference,
            enrolledId, stagedFleetSha256, enrolledCutSha256, image: controlImage, configHash, step: steps[i], id }) + '\n')) &&
          same(before, pin()));
        pins.push(before);
        if (i === 2) createdId = id;
      }
      check(same(root, boundary()));
      return { root, pins, heartbeat, createdId };
    }
    const first = scan();
    check(await context.assertOwnership() === true && same(first, scan()));
    check(await context.assertOwnership() === true && same(first.root, boundary()));
    return Object.freeze({ step: steps[first.pins.length - 1], createdId: first.createdId, heartbeat: first.heartbeat });
  } catch {
    throw failure();
  }
}
