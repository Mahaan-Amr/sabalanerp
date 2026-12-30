import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const repository = '/opt/sabalanerp';
const reports = repository + '/reports/deploy';
const steps = ['intent', 'removed', 'created'];
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_RELEASE_WORKER_RECORD_HOLD');
function check(ok) { if (!ok) throw failure(); }

function one(rows, event) {
  const entries = rows.filter(row => row.event === event);
  check(entries.length === 1);
  return entries[0];
}

function binding({ context, enrollment, identity, workerReference }) {
  const { session, rows } = context;
  const { deploymentId, phase, controlImage, releaseId, targetCommit } = session;
  const { enrolledId, stagedFleetSha256, enrolledCutSha256 } = enrollment;
  const { configHash } = identity;
  const beat = rows.at(-1);
  const completed = one(rows, 'biometric-installation-completed');
  const prepared = one(rows, 'biometric-installation-prepared');
  const { inventory, inventorySha256 } = one(rows, 'biometric-reader-inventory').details;
  const transitions = rows.filter(r => r.event === 'phase-transition');
  check(context.reports === reports && session.bootstrap === false && phase === 'RELEASE_STARTED' &&
    /^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(deploymentId) &&
    rows.every(row => row.deploymentId === deploymentId) &&
    same(transitions.slice(-3).map(row => row.phase), ['MUTATION_STARTED', 'MIGRATIONS_APPLIED', phase]) &&
    transitions.at(-1).sequence < beat.sequence && beat.event === 'lease-heartbeat' && beat.phase === phase &&
    Date.parse(beat.at) <= Date.now() && Date.parse(beat.details.leaseExpiresAt) > Date.now() + 30000 &&
    [beat.hash, completed.hash, completed.details.recoveryReference, configHash, workerReference,
      enrolledId, enrolledCutSha256, stagedFleetSha256, inventorySha256].every(digest) &&
    completed.phase === 'MUTATION_STARTED' && completed.details.generation === 1 &&
    completed.details.installation === prepared.hash && prepared.phase === 'REMOTE_CHECKPOINT_VERIFIED' &&
    hash([stagedFleetSha256, completed.hash, completed.details.recoveryReference]) === enrolledCutSha256 &&
    hash(inventory) === inventorySha256 && inventory.deploymentId === deploymentId &&
    inventory.releaseId === releaseId && inventory.targetCommit === targetCommit &&
    inventory.maintenanceSha256 === session.maintenanceImages.planSha256 &&
    completed.details.releaseId === releaseId && completed.details.targetCommit === targetCommit &&
    inventory.previousBackend === session.rollbackReleaseSet.backend && inventory.candidateBackend === controlImage &&
    identity.service === 'backend' && identity.name === 'sabalanerp-backend-1' &&
    identity.image === controlImage && /^sha256:[a-f0-9]{64}$/.test(controlImage) &&
    inventory.previousBackend !== controlImage && inventory.carriers.length === 2 &&
    inventory.carriers.every(row => digest(row.id) && row.id !== enrolledId));
  return { deploymentId, heartbeat: beat.hash, inventorySha256, workerReference, enrolledId,
    stagedFleetSha256, enrolledCutSha256, image: controlImage, configHash };
}

function filePin(st) {
  check(st.isFile() && st.uid === 0n && st.nlink === 1n && (st.mode & 0o7777n) === 0o400n &&
    st.size > 0n && st.size <= 4096n);
  return [st.dev, st.ino, st.size, st.ctimeNs, st.mtimeNs];
}

async function borrow(options, work) {
  let dir;
  try {
    const { assertProtectedLock } = await import('./erp-protected-routing-owner.mjs');
    const { workerStageLocator } = await import('./erp-worker-recovery-index.mjs');
    const { readPinnedContent } = await import('./prebuilt-release-plan.mjs');
    const { validatePreservationJournal } = await import('./preserved-clamav.mjs');
    const pid = process.pid;
    const { context } = options;
    const { assertOwnership, session, rows } = context;
    check(process.platform === 'linux' && process.geteuid() === 0);
    assertProtectedLock(repository);
    check(await context.assertOwnership() === true);
    validatePreservationJournal(context.rows);
    const fixed = binding(options);
    const locator = workerStageLocator(fixed.inventorySha256);
    check(locator.reference === fixed.workerReference);
    const lock = fs.fstatSync(9, { bigint: true });
    dir = fs.openSync(reports, fs.constants.O_DIRECTORY | fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const root = fs.fstatSync(dir, { bigint: true });
    const stem = 'release-worker-' + fixed.deploymentId + '-';
    const names = steps.map(step => stem + step + '.json');
    const at = '/proc/self/fd/' + dir + '/';
    const encode = (step, id) => Buffer.from(JSON.stringify({ ...fixed, step, id }) + '\n');
    function current() {
      check(pid === process.pid && process.geteuid() === 0 && options.context === context &&
        context.assertOwnership === assertOwnership && context.session === session && context.rows === rows &&
        same(binding(options), fixed));
      validatePreservationJournal(rows);
      assertProtectedLock(repository);
      const fd = fs.fstatSync(9, { bigint: true });
      check(fd.dev === lock.dev && fd.ino === lock.ino && fs.realpathSync(reports) === reports);
      for (const st of [fs.fstatSync(dir, { bigint: true }), fs.lstatSync(reports, { bigint: true })])
        check(st.isDirectory() && st.uid === 0n && !(st.mode & 0o022n) && st.dev === root.dev && st.ino === root.ino);
      locator.recheck();
    }
    function scan() {
      current();
      const files = fs.readdirSync(at).filter(name => name.startsWith(stem)).sort();
      check(same(files, names.slice(0, files.length).sort()));
      const result = [];
      for (let i = 0; i < files.length; i++) {
        const file = reports + '/' + names[i];
        const pin = filePin(fs.lstatSync(file, { bigint: true }));
        const raw = readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 });
        const { id } = JSON.parse(raw);
        check(digest(id) && (i < 2 ? id === fixed.enrolledId :
          id !== fixed.enrolledId && one(context.rows, 'biometric-reader-inventory').details.inventory.carriers
            .every(old => old.id !== id)) && raw.equals(encode(steps[i], id)) &&
          same(pin, filePin(fs.lstatSync(at + names[i], { bigint: true }))));
        result.push({ id, pin });
      }
      check(same(files, fs.readdirSync(at).filter(name => name.startsWith(stem)).sort()));
      current();
      return result;
    }
    async function verify(expected) {
      current();
      check(await context.assertOwnership() === true && same(scan(), expected));
    }
    const prefix = scan();
    await verify(prefix);
    const result = await work({ prefix, verify, current, encode, dir, at, names, fixed });
    await verify(prefix);
    return result;
  } catch {
    throw failure();
  } finally {
    if (dir !== undefined) {
      try { fs.closeSync(dir); } catch { throw failure(); }
    }
  }
}

// Read-only render must reject a prior attempt, including a partial record.
export function assertFreshReleaseWorker(options) {
  return borrow(options, ({ prefix }) => { check(prefix.length === 0); });
}

// Diagnostic only. No observation permits resumption, recreation or startup.
export function readReleaseWorkerRecord(options) {
  return borrow(options, ({ prefix }) => {
    check(prefix.length > 0);
    return Object.freeze({ step: steps[prefix.length - 1], createdId: prefix[2]?.id ?? null });
  });
}

// Original release owner only. Every write is synchronous between the two
// live checks. A partial write or failed verification is left in place.
export function withReleaseWorkerRecord(options, consume) {
  return borrow(options, async ({ prefix, verify, current, encode, dir, at, names, fixed }) => {
    check(!prefix.length && typeof consume === 'function');
    let live = true, busy = false;
    async function record(step, id) {
      try {
        const index = prefix.length;
        check(live && !busy && step === steps[index] && digest(id) &&
          (index < 2 ? id === fixed.enrolledId : id !== fixed.enrolledId &&
            one(options.context.rows, 'biometric-reader-inventory').details.inventory.carriers.every(old => old.id !== id)));
        busy = true;
        await verify(prefix);
        check(live);
        current();
        const file = fs.openSync(at + names[index], fs.constants.O_WRONLY | fs.constants.O_CREAT |
          fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o400);
        let pin;
        try {
          fs.writeFileSync(file, encode(step, id));
          fs.fsyncSync(file);
          pin = filePin(fs.fstatSync(file, { bigint: true }));
        } finally { fs.closeSync(file); }
        fs.fsyncSync(dir);
        prefix.push({ id, pin });
        await verify(prefix);
        check(live);
        busy = false;
      } catch {
        live = false;
        throw failure();
      }
    }
    try {
      const recorder = Object.freeze({
        intent: () => record('intent', fixed.enrolledId),
        removed: () => record('removed', fixed.enrolledId),
        created: id => record('created', id),
      });
      check(await consume(recorder) === undefined && live && !busy && prefix.length === steps.length);
    } finally { live = false; }
  });
}
