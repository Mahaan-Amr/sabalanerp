import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { verifyLegacyCreated } from './biometric-legacy-created.mjs';
import { withLegacyEngineObservations } from './biometric-legacy-engine-observations.mjs';
import { legacyEngineResponse } from './biometric-legacy-engine-response.mjs';
import { inspectLegacyEngineRequests, withLegacyEngineRequests } from './biometric-legacy-engine.mjs';
import { verifyInstallationRecoveryCensus } from './erp-installation-recovery-census.mjs';
import { digest } from './biometric-registry-state.mjs';
import { legacyRestorePlan, withLegacyRestoreInputs } from './biometric-legacy-restore-plan.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_TRANSITION_HOLD');
function check(ok) { if (!ok) throw failure(); }

// Private to the original partial-replacement inspection. The host retains
// the same lock, lease, journal, archive and member locator throughout.
// Only the live reader comparison changes. No method mutates the Engine.
export async function bindLegacyTransition(options, first, readerCensus) {
  const {context, session, prior, pin, recheck: originalCheck} = options;
  const {inventory} = context;
  const owner = process.pid;
  const original = hash([session, pin, prior, first]);
  const definition = {inventorySha256: prior.inventorySha256, definitionSha256: prior.definitionSha256};
  let state = 'original', busy = false;
  let previewed = false;
  let plan, before, after, expected, ids, results, version;

  function fixed() {
    check(state !== 'failed' && process.pid === owner && session.bootstrap === false &&
      (session.phase === 'MUTATION_STARTED' || (context.returnSession === session &&
        (['MIGRATIONS_APPLIED','RELEASE_STARTED'].includes(session.phase) ||
         session.phase==='GATES_PASSED' && Array.isArray(context.closedPair) && context.closedPair.length===2))) && hash([session, pin, prior, first]) === original &&
      context.inventory === inventory && hash(inventory) === definition.inventorySha256 &&
      (!plan || (plan.reference === prior.reference && plan.decision === prior.decision &&
        plan.inventorySha256 === definition.inventorySha256)) &&
      (!ids || same(ids, results)));
  }

  async function ownership() {
    fixed();
    check(await context.guard() === true);
    // The host replays the signed decision against the original snapshot,
    // not against the newly created rows.
    check(same(await context.readVerifiedDefinitionPin(), definition));
    check(await context.guard() === true);
    fixed();
  }

  async function census() {
    await ownership();
    const rows = readerCensus();
    check(Array.isArray(rows) && rows.every(row => digest(row.Id)) &&
      new Set(rows.map(row => row.Id)).size === rows.length);
    await ownership();
    return rows;
  }

  // Keep this exact function object for the plan's one-shot render pins.
  async function recheck() {
    if (state === 'original') {
      await ownership();
      const result = await originalCheck();
      check(result === undefined || result === true);
      await ownership();
    } else if (state === 'returned') {
      // The first guard after the synchronous borrow must account for the
      // exact IDs before switching to a stable post-creation census.
      await checkCreated();
    } else {
      check(['vacant', 'comparing', 'compared'].includes(state));
      check(hash(await census()) === expected);
    }
  }

  async function exclusive(work) {
    try {
      check(!busy && state !== 'failed');
      busy = true;
      await work();
      fixed();
      busy = false;
    } catch {
      state = 'failed';
      before = after = undefined;
      throw failure();
    }
  }

  function live() {
    fixed();
    check(options.checkLiveHost() === true);
    return true;
  }

  function observe(target, metadata, consume) {
    withLegacyEngineObservations({plan:target, inventory, metadata, execute:options.execute, guard:live},
      ({composeVersion, observations}) => {
        const evidence = new Map();
        for (const {service} of target.readers) {
          const {image, volumes} = observations.get(service);
          evidence.set(service, {...metadata.get(service), image, volumes});
        }
        consume({plan:target, inventory, composeVersion, evidence});
      });
  }

  function inspectInputs(target, worker, api, metadata) {
    check(state === 'original' && !plan);
    observe(target, metadata, inputs => inspectLegacyEngineRequests(inputs, worker, api));
    previewed = true;
  }

  const bound = Object.freeze({...options, recheck, inspectInputs});
  await exclusive(async () => {
    check(typeof readerCensus === 'function' && typeof originalCheck === 'function' &&
      Array.isArray(first) && same(await census(), first));
    await recheck();
    plan = await legacyRestorePlan(bound);
    await recheck();
  });

  // A diagnostic has no removal capability. An authorized owner must
  // acknowledge each staged ID before any absence can be accepted.
  async function captureBefore(removeStaged) {
    await exclusive(async () => {
      check(state === 'original');
      const staged = new Set(plan.readers.filter(item => ['created','drained'].includes(item.state)).map(item => item.observedId));
      const preserved = first.filter(row => !staged.has(row.Id));
      check(first.length === preserved.length + staged.size &&
        preserved.length + plan.readers.length === inventory.carriers.length);
      check(previewed && typeof removeStaged === 'function' && !types.isAsyncFunction(removeStaged) &&
        !types.isGeneratorFunction(removeStaged) && !types.isProxy(removeStaged));
      await recheck();
      const removed = [];
      const verify = current => verifyInstallationRecoveryCensus({plan, inventory, first, current, removed,
        replacement:context.returnSession === session ? context.replacement : undefined,
        closedPair:context.returnSession === session ? context.closedPair : undefined});
      state = 'vacating';
      verify(await census());
      for (const item of plan.readers) {
        if (!['created','drained'].includes(item.state)) continue;
        live();
        verify(readerCensus());
        check(removeStaged(item) === item.observedId);
        removed.push(item.observedId);
        live();
        verify(await census());
      }
      before = await census();
      verify(before);
      fixed();
      check(same(before, preserved) && before.every(row => row.State.Status === 'exited' &&
        inventory.carriers.some(old => old.id === row.Id && old.image === row.Image &&
          old.service === row.Config.Labels['com.docker.compose.service'])));
      expected = hash(before);
      state = 'vacant';
      await recheck();
    });
  }

  async function checkCreated() {
    check(state === 'returned' && hash(before) === expected);
    after = await census();
    fixed();
    const remaining = new Map(after.map(row => [row.Id, row]));
    for (const old of before) {
      check(same(remaining.get(old.Id), old) && remaining.delete(old.Id));
    }
    for (const [service, id] of ids) {
      const row = remaining.get(id);
      check(row && remaining.delete(id) && row.State.Status === 'created' &&
        row.Config.Labels['com.docker.compose.version'] === version &&
        row.Config.Labels['com.docker.compose.service'] === service);
    }
    check(!remaining.size);
    expected = hash(after);
    state = 'comparing';
    await recheck();
  }

  // Only the owner can supply Engine results, synchronously while both
  // inputs are live. Never infer IDs from names or a census difference.
  async function withCreationInputs(submit, record) {
    await exclusive(async () => {
      check(state === 'vacant' && [submit, record].every(fn => typeof fn === 'function' &&
        !types.isAsyncFunction(fn) && !types.isGeneratorFunction(fn) && !types.isProxy(fn)));
      await recheck();
      const checkLegacyCreation = await withLegacyRestoreInputs(bound, plan, (worker, api, metadata) => {
        fixed();
        check(state === 'vacant' && hash(before) === expected);
        let createdIds;
        observe(plan, metadata, inputs => {
          version = inputs.composeVersion;
          createdIds = withLegacyEngineRequests(inputs, worker, api, requests => {
            const accepted = new Map();
            let snapshot = before;
            for (const [service, bytes] of requests) {
              live();
              check(same(readerCensus(), snapshot));
              observe(plan, metadata, fresh => check(same(inputs, fresh)));
              live();
              const {status, body} = submit(service, bytes);
              const id = legacyEngineResponse({plan, inventory, createdIds:accepted, service, status, body});
              check(first.every(row => row.Id !== id) && before.every(row => row.Id !== id));
              // The owner must persist the actual response before any next
              // submission. No retry or inference if acknowledgement is lost.
              check(record(service, id) === true);
              accepted.set(service, id);
              live();
              const next = readerCensus();
              const current = new Map(next.map(row => [row.Id, row]));
              check(current.size === next.length && current.size === snapshot.length + 1 &&
                snapshot.every(row => same(current.get(row.Id), row)) &&
                current.get(id)?.Config.Labels['com.docker.compose.version'] === version);
              const readers = Object.freeze(plan.readers.filter(item => accepted.has(item.service)));
              const partial = Object.freeze({...plan, readers});
              const rows = readers.map(item => current.get(accepted.get(item.service)));
              verifyLegacyCreated({plan:partial, inventory, rows}, worker, api);
              snapshot = next;
              live();
            }
            return accepted;
          });
        });
        fixed();
        check(types.isMap(createdIds) && Object.getPrototypeOf(createdIds) === Map.prototype &&
          Reflect.ownKeys(createdIds).length === 0 && createdIds.size === plan.readers.length);
        results = createdIds;
        ids = new Map(createdIds);
        const previous = new Set([...inventory.carriers.map(old => old.id), ...first.map(row => row.Id)]);
        check(new Set(ids.values()).size === ids.size && plan.readers.every(({service}) =>
          digest(ids.get(service)) && !previous.has(ids.get(service))));
        state = 'returned';
      });
      check(state === 'comparing' && hash(after) === expected);
      await recheck();
      await checkLegacyCreation({before, after, createdIds: ids});
      await recheck();
      fixed();
      before = after = undefined;
      state = 'compared';
    });
  }

  return Object.freeze({plan, recheck: () => exclusive(recheck), captureBefore, withCreationInputs});
}
