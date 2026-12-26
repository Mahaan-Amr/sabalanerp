import fs from 'node:fs/promises';
import {constants, fstatSync, lstatSync, readFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {browserRoutingIdentity, compileBrowserRoutingRegistry, hasPairedRoutes, ERP_ROUTING_FORMAT, BROWSER_SUPPORT_MS} from './browser-release-routing.mjs';
import {withErpRetirementProof} from './erp-edge-retirement-channel.mjs';

const fail = code => { throw Object.assign(new Error(code), {code}); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const encode = value => Buffer.from(JSON.stringify(canonical(value)) + '\n');
const exact = (value, keys) => value && !Array.isArray(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const MAXIMUM_ENTRIES = 8192;
const MAXIMUM_RECORD_BYTES = 4 * 1024 * 1024;
const MAXIMUM_HISTORY_BYTES = 64 * 1024 * 1024;
const filename = generation => `published-${String(generation).padStart(8, '0')}.json`;
const same = (left, right) => encode(left).equals(encode(right));
const digest = /^[a-f0-9]{64}$/;
const buildId = /^[a-z][a-z0-9_-]{7,95}$/;

/** Encode an already validated transition against the locked publication inventory. */
export function encodeBrowserPublication(record, {total, previousCurrent, rollbackBuildId}) {
  const bytes = encode(record);
  if (bytes.length > MAXIMUM_RECORD_BYTES || total + bytes.length > MAXIMUM_HISTORY_BYTES) fail('BROWSER_ROUTING_HISTORY_CAPACITY');
  const {registry, generation} = record;
  if (registry.format !== ERP_ROUTING_FORMAT || !previousCurrent) return bytes;
  const target = registry.current.erp === previousCurrent ? rollbackBuildId : previousCurrent;
  if (!target || registry.current.erp === rollbackBuildId) return bytes;
  if (generation >= MAXIMUM_ENTRIES) fail('BROWSER_ROUTING_INVENTORY_CAPACITY');
  // On return the two builds exchange nulls and fixed-width ISO timestamps.
  // Both digests also keep their widths. Size the normal publication envelope
  // with the restored id and next generation, excluding any retirement proof.
  const rollbackBytes = encode({
    format: 'sabalan-browser-publication/v1', generation: generation + 1,
    previousPublicationSha256: record.previousPublicationSha256, registryIdentity: record.registryIdentity,
    registry: {...registry, generation: generation + 1, current: {erp: target}},
  }).length;
  if (rollbackBytes > MAXIMUM_RECORD_BYTES || total + bytes.length + rollbackBytes > MAXIMUM_HISTORY_BYTES) {
    fail('BROWSER_ROUTING_HISTORY_CAPACITY');
  }
  return bytes;
}

/** The writer retains the same already-locked native open file description.
 * Merely opening the named file, a live PID, or a lease timestamp is insufficient.
 */
export class BrowserRoutingPublicationLock {
  #file; #descriptor; #identity;
  constructor({file, descriptor, identity}) {
    if (process.platform !== 'linux' || typeof file !== 'string' || !path.isAbsolute(file)
      || !Number.isSafeInteger(descriptor) || descriptor < 3 || descriptor > 1024
      || !exact(identity, ['device', 'inode', 'ownerUid']) || !/^[1-9][0-9]{0,24}$/.test(identity.device)
      || !/^[1-9][0-9]{0,24}$/.test(identity.inode) || identity.ownerUid !== process.getuid()) {
      fail('BROWSER_ROUTING_NATIVE_LOCK_REQUIRED');
    }
    this.#file = file; this.#descriptor = descriptor; this.#identity = Object.freeze({...identity});
    this.assertOwned();
  }
  assertOwned() {
    const named = lstatSync(this.#file, {bigint: true}), inherited = fstatSync(this.#descriptor, {bigint: true});
    const matches = value => value.isFile() && value.dev.toString() === this.#identity.device
      && value.ino.toString() === this.#identity.inode && value.uid === BigInt(this.#identity.ownerUid)
      && value.nlink === 1n && value.size === 0n && (value.mode & 0o077n) === 0n;
    const parent = lstatSync(path.dirname(this.#file), {bigint: true});
    if (realpathSync(this.#file) !== this.#file || !matches(named) || !matches(inherited)
      || !parent.isDirectory() || parent.uid !== BigInt(this.#identity.ownerUid) || (parent.mode & 0o077n) !== 0n) {
      fail('BROWSER_ROUTING_NATIVE_LOCK_CHANGED');
    }
    const info = readFileSync(`/proc/self/fdinfo/${this.#descriptor}`, 'utf8');
    const locked = [...info.matchAll(/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:(\d+)\s+0\s+EOF\s*$/gm)];
    if (!locked.some(value => value[1] === this.#identity.inode)) fail('BROWSER_ROUTING_NATIVE_LOCK_UNPROVEN');
  }
}

/** Append-only routing publication, NOT release admission. The owned release
 * controller must establish recovery, compatibility and exact live slot proof
 * before invoking publish, and retain its exclusive native publication lock
 * through the supplied ownership checks. There is no CLI or public writer.
 *
 * Readers derive the head from contiguous immutable publications, rather than
 * a mutable current pointer that could silently regress after proxy restart.
 * An ERP retirement records original edge quiescence beside the immutable
 * predecessor and preserves the current and previous serving identities.
 */
export class BrowserRoutingStore {
  #directory;
  #assertOwner;
  #root;
  #busy = false;
  #maximumObserved = 0;

  constructor({directory, publicationLock, assertReleaseOwnership}) {
    if (process.platform !== 'linux' || typeof directory !== 'string' || !path.isAbsolute(directory) || path.resolve(directory) !== directory
      || ((publicationLock !== undefined || assertReleaseOwnership !== undefined)
        && (!(publicationLock instanceof BrowserRoutingPublicationLock) || typeof assertReleaseOwnership !== 'function'))) {
      fail('BROWSER_ROUTING_STORE_CONFIGURATION_INVALID');
    }
    this.#directory = directory;
    this.#assertOwner = async () => {
      if (!publicationLock) fail('BROWSER_ROUTING_READ_ONLY');
      publicationLock.assertOwned(); await assertReleaseOwnership(); publicationLock.assertOwned();
    };
  }

  async #assertRoot() {
    const value = await fs.lstat(this.#directory, {bigint: true});
    if (!value.isDirectory() || await fs.realpath(this.#directory) !== this.#directory
      || value.uid !== BigInt(process.getuid()) || (value.mode & 0o077n) !== 0n
      || (this.#root && (value.dev !== this.#root.dev || value.ino !== this.#root.ino))) fail('BROWSER_ROUTING_STORE_ROOT_UNPROVEN');
    this.#root ??= {dev: value.dev, ino: value.ino};
  }

  async #syncDirectory(directory = this.#directory) {
    const file = await fs.open(directory, 'r');
    try {await file.sync();} finally {await file.close();}
  }

  async #read(file) {
    await this.#assertRoot();
    const handle = await fs.open(path.join(this.#directory, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat({bigint: true});
      if (!before.isFile() || before.nlink !== 1n || before.size < 1n || before.size > BigInt(MAXIMUM_RECORD_BYTES)
        || before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n) !== 0n) {
        fail('BROWSER_ROUTING_PUBLICATION_UNSAFE');
      }
      const bytes = await handle.readFile();
      const after = await handle.stat({bigint: true}), named = await fs.lstat(path.join(this.#directory, file), {bigint: true});
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
        || before.dev !== named.dev || before.ino !== named.ino || after.nlink !== 1n) fail('BROWSER_ROUTING_PUBLICATION_CHANGED');
      let record;
      try {record = JSON.parse(bytes);} catch {fail('BROWSER_ROUTING_PUBLICATION_INVALID');}
      if (!bytes.equals(encode(record))) fail('BROWSER_ROUTING_PUBLICATION_INVALID');
      // A concurrent reader can see an atomic rename before the publisher's
      // directory fsync. Make the observed publication durable before routing.
      await handle.sync();
      await this.#syncDirectory(); await this.#assertRoot();
      return {record, bytes, sha256: sha(bytes)};
    } finally {await handle.close();}
  }

  async #head() {
    await this.#assertRoot();
    const entries = await fs.readdir(this.#directory);
    if (entries.length > MAXIMUM_ENTRIES || entries.some(name => !/^published-\d{8}\.json$/.test(name)
      && !/^\.prepared-[a-f0-9-]{36}\.json$/.test(name))) fail('BROWSER_ROUTING_INVENTORY_UNPROVEN');
    const published = entries.filter(name => name.startsWith('published-')).sort();
    if (published.length < this.#maximumObserved) fail('BROWSER_ROUTING_HISTORY_REGRESSED');
    let prior = null, total = 0, rollbackBuildId = null;
    let rollbackFrom = null;
    const supportPromises = new Map();
    const seenBuildIds = new Set(), seenSlotIds = new Set();
    const retiredFrontends = new Map();
    const promotedFrontends = new Map();
    for (let index = 0; index < published.length; index++) {
      if (published[index] !== filename(index + 1)) fail('BROWSER_ROUTING_HISTORY_GAP');
      const current = await this.#read(published[index]); total += current.bytes.length;
      if (total > MAXIMUM_HISTORY_BYTES) fail('BROWSER_ROUTING_HISTORY_CAPACITY');
      const {record} = current;
      const retirement = record?.format === 'sabalan-browser-publication/erp-retirement-v1';
      const keys = ['format', 'generation', 'previousPublicationSha256', 'registryIdentity', 'registry'];
      if (!exact(record, retirement ? [...keys, 'retirement'] : keys)
        || (!retirement && record.format !== 'sabalan-browser-publication/v1') || record.generation !== index + 1
        || record.registry?.generation !== index + 1 || record.previousPublicationSha256 !== (prior?.sha256 ?? null)
        || record.registryIdentity !== browserRoutingIdentity(record.registry)) fail('BROWSER_ROUTING_HISTORY_INVALID');
      const previous = prior?.record.registry;
      const removed = new Set(retirement ? assertRetirement(previous, record.registry, rollbackBuildId,
        prior?.sha256, record.retirement) : []);
      for (const id of removed) retiredFrontends.set(id,{predecessor:prior.sha256,
        publicationSha256:current.sha256, build:previous.builds.find(build=>build.id===id),
        binding:previous.apiBindings.find(binding=>binding.buildId===id)});
      assertTransition(previous, record.registry, supportPromises, seenBuildIds, seenSlotIds, removed);
      rollbackFrom = null;
      if (previous?.format === ERP_ROUTING_FORMAT && previous.current.erp !== record.registry.current.erp) {
        if (!retirement && record.registry.current.erp === rollbackBuildId) rollbackFrom = prior.sha256;
        rollbackBuildId = previous.current.erp;
        const build = record.registry.builds.find(item => item.id === record.registry.current.erp);
        if (!previous.builds.some(item => item.id === build.id)) {
          promotedFrontends.set(build.id, { predecessor: prior.sha256, publicationSha256: current.sha256, build,
            previousImage: previous.builds.find(row => row.id === previous.current.erp).image });
        }
      }
      prior = current;
    }
    this.#maximumObserved = Math.max(this.#maximumObserved, published.length);
    return {head: prior, rollbackFrom, total, supportPromises, seenBuildIds, seenSlotIds, rollbackBuildId,retiredFrontends,promotedFrontends,
      prepared: entries.filter(name => name.startsWith('.prepared-'))};
  }

  async read() {
    return (await this.readPublication()).registry;
  }

  async readPublication({expectedRollbackFrom} = {}) {
    const {head, rollbackBuildId, rollbackFrom, prepared} = await this.#head();
    if (expectedRollbackFrom !== undefined && (!rollbackFrom || rollbackFrom !== expectedRollbackFrom || prepared.length)) {
      fail('BROWSER_ERP_ROLLBACK_NOT_CONFIRMED');
    }
    if (!head) fail('BROWSER_ROUTING_NOT_PUBLISHED');
    return {generation: head.record.generation, publicationSha256: head.sha256,
      registryIdentity: head.record.registryIdentity, registry: structuredClone(head.record.registry),
      ...(head.record.registry.format === ERP_ROUTING_FORMAT ? {rollbackBuildId} : {})};
  }

  async readRetiredErpFrontend(id) {
    const {retiredFrontends} = await this.#head();
    const retired = retiredFrontends.get(id);
    return retired && structuredClone(retired);
  }

  async readErpFrontendHistory() {
    const {head, prepared, promotedFrontends, retiredFrontends} = await this.#head();
    if (!head || head.record.registry.format !== ERP_ROUTING_FORMAT || prepared.length) fail('BROWSER_ROUTING_INVENTORY_UNPROVEN');
    return structuredClone({promotedFrontends, retiredFrontends});
  }

  async bootstrapErpFrontend(build, backend) {
    const registry = {
      format: ERP_ROUTING_FORMAT, generation: 1,
      current: {erp: build.id}, legacy: {erp: build.id}, builds: [build],
      apiBindings: [{...backend, buildId: build.id, browserManifestSha256: build.manifestSha256}],
    };
    return this.publish(registry, null);
  }

  async #erpPredecessor(expected) {
    await this.#assertOwner();
    const head = await this.#head();
    if (!head.head || head.head.sha256 !== expected) fail('BROWSER_ROUTING_PREDECESSOR_CHANGED');
    if (head.head.record.registry.format !== ERP_ROUTING_FORMAT) fail('BROWSER_ROUTING_GRAPH_CHANGED');
    return head;
  }

  async promoteErpFrontend(build, backend, expected) {
    const {head, supportPromises, seenBuildIds} = await this.#erpPredecessor(expected);
    const next = structuredClone(head.record.registry);
    if (seenBuildIds.has(build.id)) fail('BROWSER_ERP_BUILD_ALREADY_REGISTERED');
    next.builds.push(structuredClone(build));
    next.apiBindings.push({...backend, buildId: build.id, browserManifestSha256: build.manifestSha256});
    return this.#switchErpFrontend(next, build.id, expected, supportPromises);
  }

  async rollbackErpFrontend(expected) {
    const {head, supportPromises, rollbackBuildId} = await this.#erpPredecessor(expected);
    const next = structuredClone(head.record.registry);
    if (!rollbackBuildId) fail('BROWSER_ERP_NO_PREDECESSOR');
    return this.#switchErpFrontend(next, rollbackBuildId, expected, supportPromises);
  }

  async retireExpiredErpFrontends(buildIds, expected, edge) {
    if (!Array.isArray(buildIds) || !buildIds.length || buildIds.length > 256
      || new Set(buildIds).size !== buildIds.length || buildIds.some(id => typeof id !== 'string' || !buildId.test(id))) {
      fail('BROWSER_ERP_RETIREMENT_BUILDS_INVALID');
    }
    const ids = [...buildIds].sort();
    const {head, rollbackBuildId, prepared} = await this.#erpPredecessor(expected);
    if (prepared.length) fail('BROWSER_ROUTING_PREPARED_OPERATION_REQUIRES_INSPECTION');
    const previous = head.record.registry;
    const next = structuredClone(previous);
    next.generation++;
    next.builds = next.builds.filter(build => !ids.includes(build.id));
    next.apiBindings = next.apiBindings.filter(binding => !ids.includes(binding.buildId));
    retirementDeadlines(previous, ids, rollbackBuildId, Date.now());
    return withErpRetirementProof(edge,{buildIds:ids,publicationSha256:expected},readProof=>this.#publish(next,expected,readProof));
  }

  async #switchErpFrontend(next, target, expected, supportPromises) {
    const previous = next.builds.find(build => build.id === next.current.erp);
    const candidate = next.builds.find(build => build.id === target);
    if (!candidate || candidate === previous) fail('BROWSER_ERP_SLOT_INVALID');
    const now = Date.now();
    previous.retiredAt = new Date(now).toISOString();
    // Allow time to durably stage the publication. publish() rechecks the
    // promised full window immediately before the atomic rename.
    previous.supportUntil = new Date(Math.max(now + BROWSER_SUPPORT_MS + 60000,
      supportPromises.get(previous.id) ?? 0)).toISOString();
    candidate.retiredAt = null;
    candidate.supportUntil = null;
    next.current.erp = target;
    next.generation++;
    return this.publish(next, expected);
  }

  async publish(registry, expectedPublicationSha256) {
    return this.#publish(registry, expectedPublicationSha256);
  }

  async #publish(registry, expectedPublicationSha256, readRetirement) {
    if (this.#busy) fail('BROWSER_ROUTING_PUBLICATION_BUSY');
    this.#busy = true;
    try {
      // Freeze caller-owned objects before any await.
      registry = structuredClone(registry);
      await this.#assertOwner();
      compileBrowserRoutingRegistry(registry);
      const {head, total, prepared, supportPromises, seenBuildIds, seenSlotIds, rollbackBuildId} = await this.#head();
      if (prepared.length) fail('BROWSER_ROUTING_PREPARED_OPERATION_REQUIRES_INSPECTION');
      // A temporary intent consumes one entry before its atomic rename. Refuse
      // before creating it so exhausted publication capacity leaves reads live.
      if ((head?.record.generation ?? 0) >= MAXIMUM_ENTRIES) fail('BROWSER_ROUTING_INVENTORY_CAPACITY');
      if ((head?.sha256 ?? null) !== expectedPublicationSha256) fail('BROWSER_ROUTING_PREDECESSOR_CHANGED');
      if (registry.generation !== (head?.record.generation ?? 0) + 1) fail('BROWSER_ROUTING_GENERATION_INVALID');
      const retirement = readRetirement ? {proof: await readRetirement(), observedAt: new Date(Date.now()).toISOString()} : undefined;
      const removed = new Set(retirement ? assertRetirement(head?.record.registry, registry, rollbackBuildId,
        expectedPublicationSha256, retirement) : []);
      assertTransition(head?.record.registry, registry, supportPromises, seenBuildIds, seenSlotIds, removed);
      const record = {format: retirement ? 'sabalan-browser-publication/erp-retirement-v1' : 'sabalan-browser-publication/v1', generation: registry.generation,
        previousPublicationSha256: expectedPublicationSha256, registryIdentity: browserRoutingIdentity(registry), registry};
      if (retirement) record.retirement = retirement;
      const bytes = encodeBrowserPublication(record, {total, previousCurrent: head?.record.registry.current.erp, rollbackBuildId});
      await this.#assertOwner();
      for (let directory = this.#directory;; directory = path.dirname(directory)) {
        await this.#syncDirectory(directory); if (directory === path.dirname(directory)) break;
      }
      const temporary = `.prepared-${randomUUID()}.json`;
      const handle = await fs.open(path.join(this.#directory, temporary), 'wx', 0o600);
      try {await handle.writeFile(bytes); await handle.sync();} finally {await handle.close();}
      await this.#syncDirectory();
      const candidate = await this.#read(temporary);
      if (!candidate.bytes.equals(bytes)) fail('BROWSER_ROUTING_PREPARED_OPERATION_CHANGED');
      await this.#assertOwner(); await this.#assertRoot();
      const fresh = await this.#head();
      if ((fresh.head?.sha256 ?? null) !== expectedPublicationSha256 || fresh.prepared.length !== 1
        || fresh.prepared[0] !== temporary) fail('BROWSER_ROUTING_PREDECESSOR_CHANGED');
      const target = path.join(this.#directory, filename(registry.generation));
      try {await fs.lstat(target); fail('BROWSER_ROUTING_GENERATION_REUSED');}
      catch (error) {if (error.code !== 'ENOENT') throw error;}
      // The controller's exclusive native lock prevents another legitimate
      // writer between the last predecessor check and the atomic publication.
      await this.#assertOwner();
      if (registry.format === ERP_ROUTING_FORMAT && head && head.record.registry.current.erp !== registry.current.erp) {
        const retired = registry.builds.find(build => build.id === head.record.registry.current.erp);
        if (!retired || Date.parse(retired.supportUntil) < Date.now() + BROWSER_SUPPORT_MS) {
          fail('BROWSER_ROUTING_SUPPORT_WINDOW_SHORTENED');
        }
      }
      if (retirement) {
        if (!same(retirement.proof,await readRetirement())) fail('BROWSER_ERP_RETIREMENT_PROOF_CHANGED');
        await this.#assertOwner();
        retirementDeadlines(head.record.registry,[...removed],rollbackBuildId,Date.now());
      }
      await fs.rename(path.join(this.#directory, temporary), target);
      await this.#syncDirectory(); await this.#assertRoot(); await this.#assertOwner();
      const published = await this.#head();
      if (published.head?.sha256 !== candidate.sha256) fail('BROWSER_ROUTING_PUBLISHED_OPERATION_CHANGED');
      return {generation: registry.generation, publicationSha256: candidate.sha256, registryIdentity: record.registryIdentity};
    } finally {this.#busy = false;}
  }
}

function retirementDeadlines(previous, ids, rollbackBuildId, now) {
  return ids.map(id => {
    if (previous.current.erp === id) fail('BROWSER_ERP_CURRENT_BUILD_PROTECTED');
    if (rollbackBuildId === id) fail('BROWSER_ERP_ROLLBACK_BUILD_PROTECTED');
    const build = previous.builds.find(item => item.id === id);
    if (!build || build.retiredAt === null || build.supportUntil === null || now < Date.parse(build.supportUntil)) {
      fail('BROWSER_ERP_BUILD_NOT_EXPIRED');
    }
    return {buildId:id, retiredAt:Date.parse(build.retiredAt), supportUntil:Date.parse(build.supportUntil),
      slotId:build.slotId, image:build.image, manifestSha256:build.manifestSha256};
  });
}

function assertRetirement(previous, next, rollbackBuildId, publicationSha256, retirement) {
  if (previous?.format !== ERP_ROUTING_FORMAT || next.format !== ERP_ROUTING_FORMAT
    || previous.current.erp !== next.current.erp || !exact(retirement, ['observedAt','proof'])) fail('BROWSER_ERP_RETIREMENT_INVALID');
  const {observedAt, proof} = retirement;
  const now = Date.parse(observedAt);
  const retained = new Set(next.builds.map(build => build.id));
  const removed = previous.builds.filter(build => !retained.has(build.id)).map(build => build.id).sort();
  if (!removed.length || !Number.isFinite(now) || new Date(now).toISOString() !== observedAt
    || !exact(proof, ['edgeInstanceId','fenceId','buildIds','publicationSha256','deadlines','counts'])
    || !digest.test(proof.edgeInstanceId) || !digest.test(proof.fenceId) || proof.publicationSha256 !== publicationSha256
    || !same(proof.buildIds, removed) || !exact(proof.counts, ['active','unselected','unknown','ui','api','socket'])
    || Object.values(proof.counts).some(count => count !== 0)
    || !same(proof.deadlines, retirementDeadlines(previous, removed, rollbackBuildId, now))
    || !same(next.builds, previous.builds.filter(build => !removed.includes(build.id)))
    || !same(next.apiBindings, previous.apiBindings.filter(binding => !removed.includes(binding.buildId)))) {
    fail('BROWSER_ERP_RETIREMENT_PROOF_CHANGED');
  }
  return removed;
}

function assertTransition(previous, next, supportPromises, seenBuildIds, seenSlotIds, removed) {
  compileBrowserRoutingRegistry(next);
  if (previous && (previous.format === ERP_ROUTING_FORMAT || next.format === ERP_ROUTING_FORMAT)
    && next.format !== previous.format) fail('BROWSER_ROUTING_GRAPH_CHANGED');
  if(hasPairedRoutes(previous?.format)) {
    if(!hasPairedRoutes(next.format))fail('BROWSER_ROUTING_API_REMOVED');
    const bindings=new Map(next.apiBindings.map(binding=>[binding.buildId,binding]));
    for(const binding of previous.apiBindings) {
      if(!removed.has(binding.buildId) && (!bindings.has(binding.buildId) || !same(bindings.get(binding.buildId), binding)))fail('BROWSER_ROUTING_API_IDENTITY_CHANGED');
    }
  }
  for (const build of next.builds) {
    if (build.supportUntil !== null && Date.parse(build.supportUntil) < (supportPromises.get(build.id) ?? -Infinity)) {
      fail('BROWSER_ROUTING_HISTORICAL_SUPPORT_SHORTENED');
    }
    if (next.format === ERP_ROUTING_FORMAT && !previous?.builds.some(old => old.id === build.id)) {
      if (seenBuildIds.has(build.id)) fail('BROWSER_ERP_BUILD_ALREADY_REGISTERED');
      if (seenSlotIds.has(build.slotId)) fail('BROWSER_ERP_SLOT_ID_REUSED');
      seenBuildIds.add(build.id);
      seenSlotIds.add(build.slotId);
    }
  }
  if (!previous) {
    if (next.format === ERP_ROUTING_FORMAT && !next.builds.some(build => build.id === next.legacy.erp)) fail('BROWSER_ROUTING_LEGACY_OWNER_CHANGED');
    for (const build of next.builds) if (build.supportUntil !== null) supportPromises.set(build.id, Date.parse(build.supportUntil));
    return;
  }
  const before = new Map(previous.builds.map(build => [build.id, build]));
  const after = new Map(next.builds.map(build => [build.id, build]));
  for (const [id, old] of before) {
    const current = after.get(id);
    if (removed.has(id)) continue;
    if (!current) fail('BROWSER_ROUTING_SUPPORTED_BUILD_REMOVED');
    const fixed = ({retiredAt, supportUntil, ...immutable}) => immutable;
    if (!encode(fixed(current)).equals(encode(fixed(old)))) fail('BROWSER_ROUTING_BUILD_IDENTITY_CHANGED');
    if (old.retiredAt !== null && current.retiredAt !== null
      && (current.retiredAt !== old.retiredAt || Date.parse(current.supportUntil) < Date.parse(old.supportUntil))) {
      fail('BROWSER_ROUTING_SUPPORT_WINDOW_SHORTENED');
    }
    if (old.retiredAt !== null && current.retiredAt === null && next.current[old.application] !== id) {
      fail('BROWSER_ROUTING_RETIREMENT_RESET');
    }
    if (previous.current[old.application] === id && next.current[old.application] !== id && current.retiredAt === null) {
      fail('BROWSER_ROUTING_RETIREMENT_REQUIRED');
    }
  }
  for (const application of ['erp', 'inquiry']) {
    // Uninstrumented pre-bootstrap tabs retain one immutable ambiguity owner.
    if (next.legacy[application] !== previous.legacy[application]) fail('BROWSER_ROUTING_LEGACY_OWNER_CHANGED');
  }
  for (const build of next.builds) if (build.supportUntil !== null) supportPromises.set(build.id, Date.parse(build.supportUntil));
}
