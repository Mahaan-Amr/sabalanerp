import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { digest } from './biometric-registry-state.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure = () => new Error('ERP_LEGACY_ENGINE_OBSERVATION_HOLD');
function check(ok) { if (!ok) throw failure(); }
function synchronous(fn) {
  return typeof fn === 'function' && !types.isAsyncFunction(fn) &&
    !types.isGeneratorFunction(fn) && !types.isProxy(fn);
}

// Borrow only inside withLegacyRestoreInputs, between the owner's awaited
// checks. execute is the host's fixed-environment synchronous reader.
// guard must recheck the live host and transition synchronously and return true.
export function withLegacyEngineObservations({plan, inventory, metadata, execute, guard}, consume) {
  const observations = new Map();
  try {
    check([execute, guard, consume].every(synchronous) && Object.isFrozen(plan) &&
      Object.isFrozen(plan.readers) && Array.isArray(plan.readers) && [1,2].includes(plan.readers.length) &&
      digest(plan.reference) && digest(plan.decision) && types.isMap(metadata) && metadata.size === 2 &&
      inventory.format === 'sabalan-biometric-reader-inventory/v1' && inventory.carriers.length === 2 &&
      inventory.previousBackend !== inventory.candidateBackend);
    const pid = process.pid;
    const pin = hash([...metadata]);
    function current() {
      check(process.pid === pid && guard() === true && hash(inventory) === plan.inventorySha256 &&
        hash([...metadata]) === pin);
    }
    function read(args) {
      current();
      const text = execute('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args]);
      current();
      check(typeof text === 'string' && text.length > 0);
      return text;
    }
    current();
    const [worker, api] = inventory.carriers;
    check(worker.service === 'backend' && /^backend-api-[a-f0-9]{48}$/.test(api.service) &&
      metadata.has(worker.service) && metadata.has(api.service));
    const targets = new Map();
    const imageIds = new Set();
    const names = new Set();
    for (const item of plan.readers) {
      const {service, image} = item;
      const old = inventory.carriers.find(row => row.service === service);
      const {mounts, previousVersion} = metadata.get(service);
      check(Object.isFrozen(item) && !targets.has(service) && digest(old.id) && old.id === item.previousId &&
        image === old.image && /^sha256:[a-f0-9]{64}$/.test(image) && item.mountsSha256 === old.mountsSha256 &&
        Array.isArray(mounts) && mounts.length === 13 && hash(mounts.map(hash).sort()) === old.mountsSha256);
      const volumes = new Set();
      const destinations = new Set();
      for (const tuple of mounts) {
        check(Array.isArray(tuple) && tuple.length === 7);
        const [type, name, source, target] = tuple;
        check(!destinations.has(target));
        destinations.add(target);
        if (type === 'bind') {
          check(name === null);
          continue;
        }
        check(type === 'volume' && typeof name === 'string' && !volumes.has(name));
        const recovery = service === 'backend' && name === 'sabalanerp_backend_recovery' &&
          target === '/app/storage/recovery';
        check(recovery || /^sabalanerp_(?:backend_(?:uploads|storage_[a-z_]+)|recovery_coordination)$/.test(name));
        check(source === '/var/lib/docker/volumes/' + name + '/_data');
        volumes.add(name);
        names.add(name);
      }
      check(volumes.has('sabalanerp_recovery_coordination'));
      targets.set(service, {image, volumes, previousVersion});
      imageIds.add(image);
    }
    const composeVersion = read(['compose', 'version', '--short']).replace(/^v/, '');
    check(/^[0-9][0-9A-Za-z.+_-]*$/.test(composeVersion) &&
      [...targets.values()].every(row => row.previousVersion === composeVersion));
    const images = JSON.parse(read(['image', 'inspect', ...imageIds]));
    check(Array.isArray(images) && images.length === imageIds.size);
    const byId = new Map();
    for (const {Id, Config} of images) {
      check(imageIds.delete(Id));
      const {Entrypoint, Cmd, Labels, Volumes, Env} = Config;
      byId.set(Id, {Id, Config:{Entrypoint, Cmd, Labels, Volumes, Env}});
    }
    const rows = JSON.parse(read(['volume', 'inspect', ...names]));
    check(Array.isArray(rows) && rows.length === names.size);
    const byName = new Map();
    for (const {Name, Driver, Scope, Mountpoint, Options} of rows) {
      check(names.delete(Name) && Driver === 'local' && Scope === 'local' &&
        Mountpoint === '/var/lib/docker/volumes/' + Name + '/_data' &&
        (Options === null || same(Options, {})));
      byName.set(Name, {Name, Driver, Scope, Mountpoint, Options});
    }
    for (const [service, {image, volumes}] of targets) {
      observations.set(service, {image:byId.get(image), volumes:[...volumes].map(name => byName.get(name))});
    }
    current();
    check(consume({composeVersion, observations}) === undefined);
    current();
  } catch {
    throw failure();
  } finally {
    observations.clear();
  }
}
