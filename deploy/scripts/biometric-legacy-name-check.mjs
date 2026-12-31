import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';

function check(ok) {
  if (!ok) throw new Error('ERP_LEGACY_NAME_OBSERVATION_HOLD');
}

function targets(plan, inventory) {
  const hash = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
  check(inventory.format === 'sabalan-biometric-reader-inventory/v1' &&
    inventory.previousBackend !== inventory.candidateBackend &&
    plan.inventorySha256 === hash && digest(plan.decision) && digest(plan.reference) &&
    Object.isFrozen(plan) && Array.isArray(plan.readers) && Object.isFrozen(plan.readers) &&
    plan.readers.length >= 1 && plan.readers.length <= 2);
  const worker = enrollmentWorker(inventory);
  const [backend, api] = inventory.carriers;
  check(inventory.carriers.length === 2 && backend.service === 'backend' &&
    backend.image === worker.image && backend.activeClaimSha256 === inventory.priorWorker &&
    digest(backend.id) && digest(api.id) && backend.id !== api.id &&
    inventory.readers.some(item => item.service === api.service && item.image === api.image) &&
    /^backend-api-[a-f0-9]{48}$/.test(api.service));
  const original = new Map(inventory.carriers.map(item => [item.service, item]));
  const seen = new Set();
  const result = plan.readers.map(item => {
    const old = original.get(item.service);
    check(Object.isFrozen(item) && old && original.delete(old.service) &&
      item.previousId === old.id && item.image === old.image && digest(item.configHash) &&
      digest(old.mountsSha256) && item.mountsSha256 === old.mountsSha256);
    if (['created','drained'].includes(item.state)) {
      check(digest(item.observedId) && !seen.has(item.observedId) &&
        inventory.carriers.every(row => row.id !== item.observedId));
      seen.add(item.observedId);
    } else check(item.state === 'census-gap' && item.observedId === null);
    // readerInventory verified this exact Compose name before drain. No
    // command argument, current label or caller-provided name selects it.
    return {service: old.service, name: 'sabalanerp-' + old.service + '-1',
      previousId: old.id, observedId: item.observedId};
  });
  check(result.length === 1 || (result.length === 2 && [1, 2].includes(seen.size)));
  return result;
}

function engineNames() {
  // Include all projects, one-offs, unlabelled and stopped containers.
  const raw = execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
    'ps', '--all', '--no-trunc', '--format', '{{.ID}} {{.Names}}'], {
    cwd: '/opt/sabalanerp', encoding: 'utf8', env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'},
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 12000, maxBuffer: 16 * 1024 ** 2,
  });
  check(raw.endsWith('\n'));
  const ids = new Set();
  const names = new Map();
  for (const line of raw.slice(0, -1).split('\n')) {
    const match = /^([a-f0-9]{64}) ([a-zA-Z0-9][a-zA-Z0-9_.-]*)$/.exec(line);
    check(match && !ids.has(match[1]) && !names.has(match[2]));
    ids.add(match[1]);
    names.set(match[2], match[1]);
  }
  return names;
}

// Called only by the live partial-replacement owner with its own recheck.
// No reservation is made. Absence in a snapshot cannot authorize creation.
export async function observeLegacyNames(plan, inventory, guard) {
  try {
    check(process.platform === 'linux' && process.geteuid() === 0 && typeof guard === 'function');
    const owner = process.pid;
    const expected = targets(plan, inventory);
    async function current() {
      const result = await guard();
      check((result === undefined || result === true) && process.pid === owner &&
        process.geteuid() === 0 && same(targets(plan, inventory), expected));
    }
    await current();
    const first = engineNames();
    await current();
    const second = engineNames();
    await current();
    check(same(first, second));
    const allIds = new Set(second.values());
    // An exited predecessor omitted from the restore plan must keep its slot.
    for (const old of inventory.carriers) {
      if (!expected.some(item => item.service === old.service))
        check(second.get('sabalanerp-' + old.service + '-1') === old.id);
    }
    return Object.freeze(expected.map(({service, name, previousId, observedId}) => {
      const occupant = second.get(name);
      check(observedId === null || occupant === observedId);
      return Object.freeze({service, name: '/' + name, occupied: occupant !== undefined,
        previousIdPresent: allIds.has(previousId)});
    }));
  } catch {
    throw new Error('ERP_LEGACY_NAME_OBSERVATION_HOLD');
  }
}

// A restored prefix must own precisely these names across all projects.
// Never derive an ID from Engine names or accept a renamed predecessor.
export async function checkLegacyReplayNames(plan, inventory, createdIds, recheck) {
  try {
    await recheck();
    const expected = targets(plan, inventory);
    const first = engineNames();
    await recheck();
    const second = engineNames();
    check(same(first, second) && same(expected, targets(plan, inventory)));
    verifySlots(expected, inventory, createdIds, second);
    await recheck();
  } catch {
    throw new Error('ERP_LEGACY_REPLAY_NAME_HOLD');
  }
}

export function checkLegacySlots(plan, inventory, createdIds) {
  verifySlots(targets(plan, inventory), inventory, createdIds, engineNames());
}

function verifySlots(expected, inventory, createdIds, names) {
  const ids = new Set(names.values());
  for (const old of inventory.carriers) {
    const item = expected.find(row => row.service === old.service);
    const name = 'sabalanerp-' + old.service + '-1';
    if (!item) check(names.get(name) === old.id);
    else {
      check(!ids.has(old.id) && !ids.has(item.observedId));
      if (createdIds.has(old.service)) check(names.get(name) === createdIds.get(old.service));
      else check(!names.has(name));
    }
  }
}
