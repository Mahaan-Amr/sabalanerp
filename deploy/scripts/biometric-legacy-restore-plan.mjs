import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';
import { withRecoveredApis } from './erp-retained-api-recovery.mjs';
import { readWorkerRecoveryIndex } from './erp-worker-recovery-index.mjs';
import { verifyWorkerRollbackMember } from './erp-worker-rollback-compose.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function check(ok) {
  if (!ok) throw new Error('ERP_LEGACY_RESTORE_PLAN_UNPROVEN');
}

// Only inspectPartialReplacement owns these observations. A project gap
// does not prove that a Docker name is free or authorize replacing a peer.
function classify(inventory, prior) {
  const [worker, api] = inventory.carriers;
  check(inventory.carriers.length === 2 && worker.service === 'backend' &&
    /^backend-api-[a-f0-9]{48}$/.test(api.service) && worker.id !== api.id &&
    inventory.previousBackend !== inventory.candidateBackend &&
    Array.isArray(prior.facts) && [1, 2].includes(prior.facts.length));
  const remaining = new Map(inventory.carriers.map(old => [old.service, old]));
  const seen = new Set();
  const result = new Map();
  for (const fact of prior.facts) {
    const [service, id, created, finished] = fact;
    const old = remaining.get(service);
    check(fact.length === 4 && remaining.delete(service) && digest(id) && !seen.has(id) &&
      typeof created === 'boolean' && created === (old.id !== id));
    seen.add(id);
    if (created) {
      check(finished === '0001-01-01T00:00:00Z' && inventory.carriers.every(row => row.id !== id));
      result.set(service, Object.freeze({state: 'created', observedId: id}));
    } else {
      check(typeof finished === 'string' && Number.isFinite(Date.parse(finished)));
      result.set(service, Object.freeze({state: 'exited', observedId: id}));
    }
  }
  const [missing] = remaining.keys();
  const changed = [...result].filter(([, item]) => item.state === 'created');
  check(missing || changed.length === 1);
  if (missing) result.set(missing, Object.freeze({state: 'census-gap', observedId: null}));
  const focus = missing ?? changed[0][0];
  const role = focus === 'backend' ? 'WORKER' : 'API';
  check(prior.reason === 'BIOMETRIC_ENROLLMENT_' + role +
    (missing ? '_CENSUS_GAP_HOLD' : '_CREATED_PEER_EXITED_HOLD'));
  return result;
}

// Reuse the host's private, synchronous Compose checks inside the lifetime
// of the original buffers. Return only comparison data, never a document,
// command, receipt, or permission to create or start a container.
export async function legacyRestorePlan({context, prior, session, reports, pin, recheck,
  verifyRollbackInput, verifyStagingInput}) {
  try {
    const inventory = context.inventory;
    const cut = structuredClone(prior);
    const guard = async () => {
      await recheck();
      check(session.phase === 'MUTATION_STARTED' && session.bootstrap === false &&
        same(prior, cut) && sha(JSON.stringify(inventory)) === cut.inventorySha256);
    };
    await guard();
    check([cut.decision, cut.reference, cut.inventorySha256, cut.definitionSha256].every(digest));
    const observed = classify(inventory, cut);
    const plans = new Map();
    const reference = await readWorkerRecoveryIndex(context, async (bytes, previous) => {
      await guard();
      check(sha(bytes) === cut.definitionSha256);
      const saved = JSON.parse(bytes.toString('utf8'));
      const [worker, api] = inventory.carriers;
      check(previous.containerId === worker.id && previous.backendImage === worker.image &&
        previous.sourceCommit === enrollmentWorker(inventory).commit);

      function compare(old, input, lines, mounts) {
        const {service, id, image, mountsSha256} = old;
        check(!plans.has(service) && observed.has(service) && digest(mountsSha256));
        const before = sha(input);
        const configHash = verifyRollbackInput(input, service, image, lines, mounts);
        check(digest(configHash) && sha(input) === before);
        plans.set(service, Object.freeze({service, previousId: id, image, mountsSha256,
          ...observed.get(service), configHash}));
        return configHash;
      }

      const original = await verifyWorkerRollbackMember(context, bytes, {reports, session, pin},
        (input, service, image, lines, mounts) => {
          check(service === worker.service && image === worker.image);
          return compare(worker, input, lines, mounts);
        }, verifyStagingInput);
      check(same(original, previous));
      await guard();
      withRecoveredApis(saved, inventory, (service, enrolled, input) => {
        if (enrolled) return;
        const [entry] = saved.retainedApis;
        check(service === api.service && entry.service === service && entry.id === api.id && entry.image === api.image);
        // Compare effective values from the original definition, independently
        // of the escaped Compose representation. Preserve embedded '='.
        const values = new Map(saved.config.Env.map(line => {
          const at = line.indexOf('=');
          check(at > 0);
          return [line.slice(0, at), line.slice(at + 1)];
        }));
        check(values.size === saved.config.Env.length);
        for (const [key, value] of Object.entries(entry.changes)) values.set(key, value);
        const lines = [...values].map(([key, value]) => key + '=' + value);
        const mounts = entry.mounts.map(([Type, Name, Source, Destination, RW, Mode, Propagation]) =>
          ({Type, Name, Source, Destination, RW, Mode, Propagation}));
        compare(api, input, lines, mounts);
      });
      check(plans.size === 2);
      await guard();
    });
    check(reference === cut.reference);
    await guard();
    // Both may need restoration if one is missing and its peer was already
    // recreated. Preserve the exited predecessor without scheduling a rebuild.
    const readers = [...plans.values()].filter(item => item.state !== 'exited');
    check(readers.length > 0);
    return Object.freeze({inventorySha256: cut.inventorySha256, decision: cut.decision,
      reference, readers: Object.freeze(readers)});
  } catch {
    throw new Error('ERP_LEGACY_RESTORE_PLAN_UNPROVEN');
  }
}
