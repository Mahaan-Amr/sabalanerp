import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';

export const prepared = 'biometric-legacy-restore-prepared';
const event = 'biometric-legacy-reader-created';
const phase = 'MUTATION_STARTED';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_JOURNAL_HOLD');
function check(ok) { if (!ok) throw failure(); }

function timestamp(value) {
  const ms = Date.parse(value);
  check(Number.isSafeInteger(ms) && new Date(ms).toISOString() === value);
  return ms;
}

// The owner authenticates the original plan and the pre-create cut separately.
// Historical timestamps attest only to the lease window at append. Even a
// complete prefix is only an ID lookup for a fresh verifyLegacyCreated.
export function legacyJournalPrefix({plan, inventory, prior, before, rows}) {
  try {
    const {deploymentId, carriers} = inventory;
    const {decision, reference, inventorySha256, readers} = plan;
    check(typeof deploymentId === 'string' && deploymentId.length > 0 &&
      Object.isFrozen(plan) && Array.isArray(readers) && Object.isFrozen(readers) &&
      [1, 2].includes(readers.length) && digest(decision) && digest(reference) &&
      inventorySha256 === hash(inventory) && Array.isArray(carriers) && carriers.length === 2);
    check(Array.isArray(before) && before.length > 0 && Array.isArray(rows) &&
      rows.length > before.length && rows.length <= before.length + 1 + readers.length &&
      before[0].event === 'deployment-prepared' && !before.some(row => row.event.startsWith('biometric-legacy-')) &&
      same(rows.slice(0, before.length), before));

    const beat = before.at(-1);
    check(beat.phase === phase && beat.event === 'lease-heartbeat');
    let at = timestamp(beat.at);
    const expires = timestamp(beat.details.leaseExpiresAt);
    check(at < expires);

    // Include the exited peer and staged IDs even for an empty prefix.
    const excluded = new Set();
    const remaining = new Map();
    for (const old of carriers) {
      check(digest(old.id) && !excluded.has(old.id) && !remaining.has(old.service));
      excluded.add(old.id);
      remaining.set(old.service, old);
    }
    for (const item of readers) {
      const old = remaining.get(item.service);
      check(Object.isFrozen(item) && remaining.delete(item.service) && old.id === item.previousId &&
        old.image === item.image && old.mountsSha256 === item.mountsSha256 && digest(item.configHash));
      if (item.state === 'created') {
        check(digest(item.observedId) && !excluded.has(item.observedId));
        excluded.add(item.observedId);
      } else check(item.state === 'census-gap' && item.observedId === null);
    }

    const ids = new Map();
    let previousHash = null;
    for (const [index, row] of rows.entries()) {
      const {hash: recorded, ...unsigned} = row;
      check(row.sequence === index + 1 && row.deploymentId === deploymentId &&
        row.previousHash === previousHash && recorded === hash(unsigned));
      if (index === before.length) {
        const current = timestamp(row.at);
        check(current >= at && current < expires - 30000 &&
          same(unsigned, {sequence:index + 1, at:row.at, deploymentId, phase, event:prepared, previousHash,
            details:legacyIntent(plan, prior)}));
        at = current;
      } else if (index > before.length) {
        const {service, previousId, configHash} = readers[index - before.length - 1];
        const {id} = row.details;
        const current = timestamp(row.at);
        check(current >= at && current < expires - 30000 && digest(id) && !excluded.has(id) &&
          same(unsigned, {sequence:index + 1, at:row.at, deploymentId, phase, event, previousHash,
            details:{decision, reference, inventorySha256, service, previousId, id, configHash}}));
        excluded.add(id);
        ids.set(service, id);
        at = current;
      }
      previousHash = recorded;
    }
    return ids;
  } catch {
    throw failure();
  }
}

// The archived independent decision and sealed member must still be checked
// on every replay. Never copy inspect objects or environment data here.
export function legacyIntent(plan, prior) {
  const {decision, reference, inventorySha256, definitionSha256, facts, reason} = prior;
  check(plan.decision === decision && plan.reference === reference &&
    plan.inventorySha256 === inventorySha256 && [decision,reference,inventorySha256,definitionSha256].every(digest) &&
    /^BIOMETRIC_ENROLLMENT_(?:(WORKER|API)_(CENSUS_GAP|CREATED_PEER_EXITED)|PAIR_CREATED)_HOLD$/.test(reason) &&
    Array.isArray(facts) && [1,2].includes(facts.length) &&
    facts.every(f => Array.isArray(f) && f.length === 4 && /^(backend|backend-api-[a-f0-9]{48})$/.test(f[0]) &&
      digest(f[1]) && typeof f[2] === 'boolean' && typeof f[3] === 'string' &&
      /^[0-9T:Z.-]{20,35}$/.test(f[3]) && Number.isFinite(Date.parse(f[3]))));
  return {prior:{decision, reference, inventorySha256, definitionSha256, facts:structuredClone(facts), reason},
    planSha256:hash(plan)};
}

// Only a new heartbeat after the interrupted writer may enter diagnostics.
// Do not let a second attempt, an arbitrary suffix or an orphan result pass.
export function legacyHistory(rows) {
  const index = rows.findIndex(row => row.event.startsWith('biometric-legacy-'));
  if (index < 0) return null;
  check(index > 0 && rows[index].event === prepared && rows[index - 1].event === 'lease-heartbeat');
  let end = index + 1;
  while (rows[end]?.event === event) end++;
  check(end <= index + 3 && end < rows.length &&
    rows.slice(end).every(row => row.event === 'lease-heartbeat' && row.phase === phase &&
      timestamp(row.at) >= timestamp(rows[end - 1].at)));
  return {before:rows.slice(0,index), rows:rows.slice(0,end), prior:rows[index].details.prior,
    intentOnly:end === index + 1};
}
