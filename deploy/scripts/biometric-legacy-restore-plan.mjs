import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { verifyLegacyCreationCensus } from './biometric-legacy-created.mjs';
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
      check(inventory.carriers.every(row => row.id !== id));
      if (prior.closedPair) {
        const proof=prior.closedPair[result.size];
        check(proof[0]===id && proof[2]===finished && Date.parse(finished)>Date.parse(proof[1]));
        result.set(service,Object.freeze({state:'drained',observedId:id}));
      } else {
        check(finished === '0001-01-01T00:00:00Z');
        result.set(service, Object.freeze({state: 'created', observedId: id}));
      }
    } else {
      check(typeof finished === 'string' && Number.isFinite(Date.parse(finished)));
      result.set(service, Object.freeze({state: 'exited', observedId: id}));
    }
  }
  if (prior.closedPair) {
    check(!remaining.size && prior.reason==='ERP_CANDIDATE_PAIR_CLOSED' &&
      [...result.values()].every(item=>item.state==='drained'));
    return result;
  }
  const [missing] = remaining.keys();
  const changed = [...result].filter(([, item]) => item.state === 'created');
  check(missing || changed.length === 1 || changed.length === 2);
  if (missing) result.set(missing, Object.freeze({state: 'census-gap', observedId: null}));
  const focus = missing ?? changed[0][0];
  const role = focus === 'backend' ? 'WORKER' : 'API';
  check(prior.reason === (changed.length === 2 ? 'BIOMETRIC_ENROLLMENT_PAIR_CREATED_HOLD' :
    'BIOMETRIC_ENROLLMENT_' + role + (missing ? '_CENSUS_GAP_HOLD' : '_CREATED_PEER_EXITED_HOLD')));
  return result;
}

// Keep comparison pins for both readers, even when the exited peer is
// omitted from the restore list. Never cache Compose bytes or owner state.
const comparisons = new WeakMap();

export async function legacyRestorePlan(options) {
  const {plan, pins} = await renderPair(options);
  comparisons.set(plan, pins);
  return plan;
}

// Claim both comparisons together. Never put the pins back on the plan,
// even if the owner fails after obtaining only part of the Engine results.
export async function withLegacyRestoreInputs(options, plan, consume) {
  const pins = comparisons.get(plan);
  check(pins && comparisons.delete(plan) && typeof consume === 'function' &&
    !types.isAsyncFunction(consume) && !types.isGeneratorFunction(consume) && !types.isProxy(consume));
  const result = await renderPair(options, {plan, pins, consume});
  check(same(result.plan, plan));

  // Only the transition retains this one-shot verifier. Reopen the member
  // against the original pins; no buffers survive the first borrow.
  let pending = true;
  return async function checkLegacyCreation(observation) {
    check(pending);
    pending = false;
    const {before, after, createdIds} = observation;
    const verified = await renderPair(options, {plan, pins, consume(worker, api) {
      verifyLegacyCreationCensus({plan, inventory: options.context.inventory,
        before, after, createdIds}, worker, api);
    }});
    check(same(verified.plan, plan));
  };
}

async function renderPair({context, prior, session, reports, pin, recheck,
  verifyRollbackInput, verifyStagingInput, inspectInputs}, borrow) {
  try {
    const inventory = context.inventory;
    const cut = structuredClone(prior);
    const guard = async () => {
      const current = await recheck();
      check(current === undefined || current === true);
      check((session.phase === 'MUTATION_STARTED' || (context.returnSession === session &&
        (['MIGRATIONS_APPLIED','RELEASE_STARTED'].includes(session.phase) ||
         session.phase==='GATES_PASSED' && Array.isArray(context.closedPair) && context.closedPair.length===2))) && session.bootstrap === false &&
        same(prior, cut) && sha(JSON.stringify(inventory)) === cut.inventorySha256);
    };
    await guard();
    check([cut.decision, cut.reference, cut.inventorySha256, cut.definitionSha256].every(digest));
    if(Object.hasOwn(cut,'closedPair'))check(['RELEASE_STARTED','GATES_PASSED'].includes(session.phase) &&
      context.returnSession===session && context.replacement?.id===cut.closedPair[0][0] &&
      Array.isArray(cut.closedPair) && cut.closedPair.length===2 && same(cut.closedPair,context.closedPair));
    const observed = classify(inventory, cut);
    const plans = new Map();
    const renders = new Map();
    let consumed = false;
    if (borrow) {
      const {pins, plan} = borrow;
      check(pins.context.deref() === context && pins.recheck.deref() === recheck &&
        pins.rollback.deref() === verifyRollbackInput && pins.staging.deref() === verifyStagingInput &&
        pins.definition === cut.definitionSha256 && plan.reference === cut.reference &&
        plan.decision === cut.decision && plan.inventorySha256 === cut.inventorySha256);
    }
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
        renders.set(service, {configHash, inputSha256: before});
        plans.set(service, Object.freeze({service, previousId: id, image, mountsSha256,
          ...observed.get(service), configHash}));
        return configHash;
      }

      function compareApi(workerInput, service, enrolled, input) {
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
        const readers = [...plans.values()].filter(item => item.state !== 'exited');
        const metadata = new Map([
          [worker.service, {mounts:saved.mounts, previousVersion:saved.config.Labels['com.docker.compose.version']}],
          [api.service, {mounts:entry.mounts, previousVersion:entry.composeVersion}],
        ]);
        if (!borrow && Object.hasOwn(entry, 'composeVersion')) {
          // Older members remain inspectable but never imply a missing version.
          const preview = Object.freeze({inventorySha256:cut.inventorySha256, decision:cut.decision,
            reference:cut.reference, readers:Object.freeze(readers)});
          check(inspectInputs(preview, workerInput, input, metadata) === undefined &&
            sha(workerInput) === renders.get(worker.service).inputSha256 &&
            sha(input) === renders.get(api.service).inputSha256);
        }
        if (borrow) {
          check(!consumed && plans.size === 2 && same(readers, borrow.plan.readers) &&
            same(renders, borrow.pins.renders) && sha(workerInput) === renders.get(worker.service).inputSha256 &&
            sha(bytes) === cut.definitionSha256 && same(prior, cut) &&
            sha(JSON.stringify(inventory)) === cut.inventorySha256);
          consumed = true;
          const {consume} = borrow;
          check(consume(workerInput, input, metadata) === undefined &&
            sha(workerInput) === renders.get(worker.service).inputSha256 &&
            sha(input) === renders.get(api.service).inputSha256);
        }
      }

      const original = await verifyWorkerRollbackMember(context, bytes, {reports, session, pin},
        async (input, service, image, lines, mounts) => {
          check(service === worker.service && image === worker.image);
          const hash = compare(worker, input, lines, mounts);
          await guard();
          try {
            // The API helper zeroes each buffer immediately on return.
            // No await, buffer copy or escaping reference inside its callback.
            withRecoveredApis(saved, inventory, (name, enrolled, apiInput) =>
              compareApi(input, name, enrolled, apiInput));
          } finally {
            await guard();
          }
          return hash;
        }, verifyStagingInput);
      check(same(original, previous) && (!borrow || consumed));
      check(plans.size === 2);
      await guard();
    });
    check(reference === cut.reference);
    await guard();
    // Both may need restoration if one is missing and its peer was already
    // recreated. Preserve the exited predecessor without scheduling a rebuild.
    const readers = [...plans.values()].filter(item => item.state !== 'exited');
    check(readers.length > 0);
    const plan = Object.freeze({inventorySha256: cut.inventorySha256, decision: cut.decision,
      reference, readers: Object.freeze(readers)});
    return {plan, pins: {context: new WeakRef(context), recheck: new WeakRef(recheck),
      rollback: new WeakRef(verifyRollbackInput), staging: new WeakRef(verifyStagingInput),
      definition: cut.definitionSha256, renders}};
  } catch {
    throw new Error('ERP_LEGACY_RESTORE_PLAN_UNPROVEN');
  }
}
