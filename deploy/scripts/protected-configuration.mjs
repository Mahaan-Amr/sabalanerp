import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual as same, types } from 'node:util';
import { checkLegacyReplayNames, checkLegacySlots } from './biometric-legacy-name-check.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { legacyIntent, legacyJournalPrefix, prepared as legacyPrepared } from './biometric-legacy-journal.mjs';
import { enrollmentWorker } from './erp-enrolled-cut.mjs';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';

const [command, repository, sessionPath, deploymentId, releaseId, targetCommit, phase] = process.argv.slice(2);
const reports = path.dirname(sessionPath);
const pointer = path.join(reports, 'protected-configuration.current.json');
const journal = path.join(reports, 'active-deployment.jsonl');
const registryRoot = '/var/lib/sabalanerp/biometric-registry';
const receipt = 'protected-configuration-verified';
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function enrollment() {
  const directory = stat(registryRoot);
  if (!directory && !stat(pointer)) return null;
  assertProtectedLock(repository);
  assert.ok(directory?.isDirectory() && fs.realpathSync(registryRoot) === registryRoot);
  const pin = JSON.parse(readPinnedContent(pointer, undefined, { privatePlan: true, maximum: 1024 }));
  assert.deepEqual(Object.keys(pin).sort(), ['generation', 'recoveryReference']);
  assert.ok(Number.isSafeInteger(pin.generation) && pin.generation > 0 && valid(pin.recoveryReference));
  return pin;
}

function observeSession() {
  assertProtectedLock(repository);
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  assert.ok(session.deploymentId === deploymentId && session.releaseId === releaseId &&
    session.targetCommit === targetCommit && session.phase === phase && session.bootstrap === false);
  const file = stat(journal);
  assert.equal(file.mode & 0o077, 0);
  const raw = readPinnedContent(journal, undefined, { maximum: 16 * 1024 ** 2 }).toString('utf8');
  assert.ok(raw.endsWith('\n'));
  const rows = raw.slice(0, -1).split('\n').map(line => JSON.parse(line));
  let previousHash = null;
  for (const [index, { hash: digest, ...row }] of rows.entries()) {
    assert.ok(row.sequence === index + 1 && row.deploymentId === deploymentId &&
      row.previousHash === previousHash && hash(row) === digest);
    previousHash = digest;
  }
  assert.equal(rows[0].event, 'deployment-prepared');
  assert.equal(rows.at(-1).phase, phase);
  return { rows, previousHash, dev: file.dev, ino: file.ino, size: file.size };
}

function observe() {
  const snapshot = observeSession();
  const { rows } = snapshot;
  assert.equal(rows[0].details.protectedConfigurationRequired, true);
  const current = enrollment();
  const initial = rows[0].details.protectedConfiguration;
  assert.ok(current && valid(initial.recoveryReference) && Number.isSafeInteger(initial.generation) && initial.generation > 0);
  if (phase === 'ROLLBACK_STARTED') {
    assert.ok(current.generation >= initial.generation &&
      (current.generation === initial.generation) === (current.recoveryReference === initial.recoveryReference));
  } else assert.deepEqual(current, initial);
  return { current, initial, ...snapshot };
}

// Same wire format as deploymentHostJournal.ts. No caller-supplied receipt,
// staging file or detached writer. The synchronous append runs inside both leases.
function append(before, details, event = receipt, expiresAt = details.expiresAt) {
  const read = event === receipt ? observe : observeSession;
  assert.deepEqual(read(), before);
  const fd = fs.openSync(journal, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
  try {
    const file = fs.fstatSync(fd);
    assert.ok(file.dev === before.dev && file.ino === before.ino && file.size === before.size);
    const now = Date.now();
    assert.ok(Number.isSafeInteger(expiresAt) && expiresAt > now);
    const row = { sequence: before.rows.length + 1, at: new Date(now).toISOString(),
      deploymentId, phase, event, previousHash: before.previousHash, details };
    fs.writeFileSync(fd, JSON.stringify({ ...row, hash: hash(row) }) + '\n');
    fs.fsyncSync(fd);
    assert.equal(read().previousHash, hash(row));
  } finally { fs.closeSync(fd); }
}

// The launcher rechecks every pinned module before releasing the result.
// Never expose a credential-bearing render to a terminal or a regular file.
let composeResult;
export function releaseComposeResult() {
  assert.ok(command === 'compose' && !process.exitCode);
  if (!composeResult) return;
  if (Buffer.isBuffer(composeResult)) assert.ok(fs.fstatSync(1).isFIFO());
  process.stdout.write(composeResult);
  composeResult = undefined;
}

// The approved owner, the final Compose rendering and the process starting
// the backend share one lifetime. No overlay path, caller-supplied command,
// temporary file, log or environment variable carries the registry binding.
async function composeUnderLease(withVerifiedBiometricCompose, before) {
  const [composeAction, timeout, ...extra] = process.argv.slice(9);
  const mutating = ['create', 'rollback'].includes(composeAction);
  assert.ok(!extra.length && (mutating ? /^[1-9][0-9]{0,2}$/.test(timeout) && Number(timeout) <= 900 :
    ['config', 'hash'].includes(composeAction) && timeout === undefined));
  assert.equal(repository, '/opt/sabalanerp');
  const rollback = phase === 'ROLLBACK_STARTED';
  const forward = phase === 'RELEASE_STARTED';
  const initial = phase === 'LEASE_ACQUIRED';
  const unchanged = ['LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED',
    'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'].includes(phase);
  assert.ok(forward || rollback || unchanged);
  if (unchanged) assert.ok(!before.rows.some(row =>
    ['MUTATION_STARTED', 'ROLLBACK_STARTED', 'TRAFFIC_OPENED'].includes(row.phase)));
  if (mutating) assert.equal(composeAction, forward ? 'create' : 'rollback');
  if (composeAction === 'hash') assert.ok(forward || initial);
  if (composeAction === 'config') assert.ok(fs.fstatSync(1).isFIFO());
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  const restoring = rollback || (unchanged && (!initial || composeAction === 'rollback' ||
    process.env.DEPLOYMENT_BACKEND_IMAGE === session.rollbackReleaseSet.backend));
  const image = restoring ? session.rollbackReleaseSet.backend : session.controlImage;
  assert.ok(/^sha256:[a-f0-9]{64}$/.test(image) && process.env.DEPLOYMENT_BACKEND_IMAGE === image);
  const request = Object.freeze({ repository, sessionPath, deploymentId, releaseId, targetCommit, phase,
    command: unchanged ? 'unchanged' : 'verify', action: 'verify', composeAction });
  const prefix = ['--host=unix:///var/run/docker.sock', 'compose', '--env-file', repository + '/deploy/.env.prod',
    '-f', 'docker-compose.prod.yml', '-f', '/etc/sabalan-runtime/docker-compose.native-postgres.yml',
    '-f', '/etc/sabalan-runtime/docker-compose.host-ingress.yml'];
  const env = { ...process.env, COMPOSE_PROFILES: composeAction === 'config' ? 'deployment' : '' };
  for (const key of Object.keys(env)) {
    if (key.startsWith('DOCKER_') || key.startsWith('COMPOSE_') && key !== 'COMPOSE_PROFILES') delete env[key];
  }
  delete env.DEPLOYMENT_LEASE_TOKEN;
  env.PATH = '/usr/bin:/bin';
  env.COMPOSE_PROJECT_NAME = 'sabalanerp';
  const expires = Date.parse(before.rows.at(-1).details.leaseExpiresAt);
  let entered = false, complete = false, output;
  await withVerifiedBiometricCompose(request, async ({ overlay, assertOwnership }) => {
    assert.ok(!entered);
    entered = true;
    const guard = async () => {
      assert.ok(await assertOwnership() === true);
      assert.deepEqual(observe(), before);
      assert.ok(expires > Date.now() + 30000);
    };
    async function compose(args, input) {
      await guard();
      const limit = args[0] === 'up' ? (Number(timeout) + 10) * 1000 : 30000;
      assert.ok(expires > Date.now() + limit + 30000);
      const bytes = execFileSync('/usr/bin/docker', [...prefix, ...(input ? ['-f', '-'] : []), ...args],
        { cwd: repository, env, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 ** 2, timeout: limit });
      await guard();
      return bytes;
    }
    const render = ['config', '--format', 'json'];
    const base = JSON.parse(await compose(render));
    const service = base.services.backend;
    const key = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR';
    const target = '/run/sabalan-biometric-registry';
    assert.ok(base.name === 'sabalanerp' && service.image === image && !Object.hasOwn(service.environment, key));
    const baseJson = service.environment.BIOMETRIC_WORKSTATIONS_JSON;
    assert.ok(typeof baseJson === 'string' && baseJson.length > 0);
    const binding = typeof overlay === 'function' ? await overlay(image, baseJson) : overlay;
    assert.deepEqual(binding, { services: { backend: { image, environment: { [key]: target },
      volumes: [{ type: 'bind', source: registryRoot, target, read_only: true,
        bind: { create_host_path: false, propagation: 'rprivate' } }] } } });
    const input = Buffer.from(JSON.stringify(binding));
    const rendered = await compose(render, input);
    const effective = JSON.parse(rendered);
    const backend = effective.services.backend;
    assert.equal(backend.environment[key], target);
    delete backend.environment[key];
    const mounts = backend.volumes.filter(mount => mount.target === target);
    assert.ok(mounts.length === 1 && mounts[0].type === 'bind' && mounts[0].source === registryRoot &&
      mounts[0].read_only === true && mounts[0].bind?.propagation === 'rprivate' &&
      mounts[0].bind.create_host_path !== true);
    backend.volumes = backend.volumes.filter(mount => mount.target !== target);
    assert.deepEqual(effective, base);
    if (composeAction === 'config') output = rendered;
    else if (composeAction === 'hash') {
      const yaml = (await compose(['config'], input)).toString('utf8');
      assert.ok(yaml.length && yaml.endsWith('\n'));
      const normalized = yaml.split('\n').filter(line =>
        !/PERFORMANCE_(RUNTIME|RELEASE)_INFRASTRUCTURE_HASH:/.test(line)).join('\n');
      output = createHash('sha256').update(normalized).digest('hex');
    } else {
      await compose(['up', '-d', '--force-recreate', '--no-deps', '--no-build', '--pull', 'never',
        '--wait', '--wait-timeout', timeout, 'backend', 'frontend'], input);
    }
    await guard();
    complete = true;
  });
  assert.ok(complete);
  assert.deepEqual(observe(), before);
  composeResult = output;
}

const installationPrepared = 'biometric-installation-prepared';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Validate historical appends against their own lease, not the later
// inspection heartbeat. Neither event is a standalone publication grant.
function assertInstallationAppend(rows, event, transition) {
  const prior = rows[event.sequence - 2];
  assert.ok(event.phase === transition.phase && prior.sequence > transition.sequence &&
    prior.event === 'lease-heartbeat' && prior.phase === event.phase && prior.hash === event.previousHash &&
    Date.parse(event.at) >= Date.parse(prior.at) &&
    Date.parse(event.at) < Date.parse(prior.details.leaseExpiresAt));
}

function rollbackBinding(first) {
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  assert.deepEqual(session.maintenanceImages, first.maintenanceImages);
  const { rollbackReleaseSet: images, controlImage, maintenanceImages } = session;
  assert.ok(digest(maintenanceImages.planSha256) && maintenanceImages.content.applicationCommit === targetCommit &&
    maintenanceImages.content.images.backend.image === controlImage);
  assert.deepEqual(maintenanceImages.content.target, { composeFile: 'docker-compose.prod.yml', qaPlanSha256: null });
  assert.ok(session.previousApplicationTopology === 'erp-only' && session.targetApplicationTopology === 'erp-only');
  const roles = ['backend', 'frontend', 'nginx', 'postgres'];
  if (Object.hasOwn(images, 'clamav')) roles.push('clamav');
  assert.deepEqual(Object.keys(images).sort(), roles.sort());
  // Native Maintenance retains the retired PostgreSQL image ID as well.
  for (const role of roles) assert.match(images[role], /^sha256:[a-f0-9]{64}$/);
  if (Object.hasOwn(first, 'rollbackRuntimeBackendImage')) assert.equal(images.backend, first.rollbackRuntimeBackendImage);
  // A local comparison key for the original session only. The independently
  // measured rollbackInventory also covers retained readers and their data.
  return hash(roles.map(role => [role, images[role]]));
}

function installationCut(preparing, allowCompletion = false) {
  const before = observeSession();
  const { rows } = before;
  const first = rows[0].details;
  assert.ok(!Object.hasOwn(first, 'protectedConfigurationRequired') &&
    !Object.hasOwn(first, 'protectedConfiguration'));
  if (rows.some(row => row.event.startsWith('biometric-legacy-')))
    assert.ok(command === 'inspect-early-installation' && phase === 'MUTATION_STARTED');
  const transitions = rows.filter(row => row.event === 'phase-transition');
  const expected = ['TRAFFIC_BLOCKED', 'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'];
  const beforeMutation = phase === 'REMOTE_CHECKPOINT_VERIFIED';
  if (!beforeMutation) expected.push('MUTATION_STARTED');
  else assert.ok(!rows.some(row => row.phase === 'MUTATION_STARTED'));
  assert.deepEqual(transitions.slice(-expected.length).map(row => row.phase), expected);
  const completion = 'biometric-installation-completed';
  assert.ok(!rows.some(row => ['ROLLBACK_STARTED', 'TRAFFIC_OPENED', 'RELEASE_STARTED'].includes(row.phase) ||
    row.event === receipt || (row.event.startsWith('biometric-installation-') &&
      row.event !== installationPrepared && !(allowCompletion && row.event === completion))));
  const cuts = rows.filter(row => row.event === installationPrepared);
  assert.equal(cuts.length, preparing ? 0 : 1);
  const cut = cuts[0];
  if (cut) {
    assertInstallationAppend(rows, cut, transitions.at(beforeMutation ? -1 : -2));
    assert.deepEqual(Object.keys(cut.details).sort(), ['format', 'independentReadback', 'legacyCheckpoint',
      'releaseId', 'rollbackInventory', 'targetCommit']);
    assert.ok(cut.phase === 'REMOTE_CHECKPOINT_VERIFIED' && (beforeMutation || cut.sequence < transitions.at(-1).sequence) &&
      cut.details.format === 'sabalan-biometric-installation/v1' &&
      cut.details.releaseId === releaseId && cut.details.targetCommit === targetCommit &&
      [cut.details.legacyCheckpoint, cut.details.rollbackInventory, cut.details.independentReadback].every(digest));
  }
  const last = rows.at(-1);
  assert.equal(last.event, 'lease-heartbeat');
  const expires = Date.parse(last.details.leaseExpiresAt);
  assert.ok(expires > Date.now() + 30000);
  const completed = rows.filter(row => row.event === completion);
  assert.ok(completed.length <= 1);
  if (completed.length) assertInstallationAppend(rows, completed[0], transitions.at(-1));
  return { before, cut, expires, completion: completed[0], rollbackReleaseSetSha256: rollbackBinding(first) };
}

// Private to a single owner borrow. Never dispatch this from an inspection.
// Keep the original heartbeat and advance only over our own durable rows.
function legacyCreationRecorder({before, plan, prior, checkLiveHost}) {
  const event = 'biometric-legacy-reader-created';
  const owner = process.pid;
  assert.equal(phase, 'MUTATION_STARTED');
  assert.equal(checkLiveHost(), true);
  const {before: initial, cut, expires, rollbackReleaseSetSha256} = installationCut(false);
  assert.deepEqual(initial, before);
  assert.ok(!initial.rows.some(row => row.event.startsWith('biometric-legacy-')));
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, {maximum: 1024 ** 2}));
  const {inventory, inventorySha256, rollbackInventory} = recordedReaderInventory(initial,
    {maintenanceSha256: session.maintenanceImages.planSha256}, rollbackReleaseSetSha256);
  assert.ok(rollbackInventory === cut.details.rollbackInventory && inventory.carriers.length === 2 &&
    Object.isFrozen(plan) && Array.isArray(plan.readers) && Object.isFrozen(plan.readers) &&
    [1, 2].includes(plan.readers.length) && plan.inventorySha256 === inventorySha256 &&
    prior.inventorySha256 === inventorySha256 && prior.decision === plan.decision &&
    prior.reference === plan.reference && [plan.decision, plan.reference, inventorySha256].every(digest));
  const {decision, reference} = plan;
  const ids = new Set(inventory.carriers.map(old => old.id));
  const services = new Set();
  for (const item of plan.readers) {
    const old = inventory.carriers.find(row => row.service === item.service);
    assert.ok(Object.isFrozen(item) && !services.has(item.service) && old &&
      old.id === item.previousId && old.image === item.image && old.mountsSha256 === item.mountsSha256 &&
      digest(item.previousId) && digest(item.configHash));
    services.add(item.service);
    if (item.state === 'created') {
      assert.ok(digest(item.observedId) && !ids.has(item.observedId));
      ids.add(item.observedId);
    } else assert.ok(item.state === 'census-gap' && item.observedId === null);
  }

  let head = initial, index = 0, busy = false, failed = false;
  function current() {
    assert.ok(!failed && owner === process.pid && checkLiveHost() === true);
    assert.deepEqual(observeSession(), head);
    assert.ok(!stat(path.join(reports, 'biometric-registry', 'biometric-registry.jsonl')) &&
      !stat(pointer) && !stat(path.join(reports, 'biometric-registry.prepared.json')));
    const now = Date.now();
    assert.ok(now >= Date.parse(head.rows.at(-1).at) && expires > now + 30000);
  }
  const expected = new Map();
  function verifyPrefix() {
    assert.deepEqual(legacyJournalPrefix({plan, inventory, prior, before:initial.rows, rows:head.rows}), expected);
  }
  function prepare() {
    try {
      assert.ok(!busy && !failed && head === initial);
      busy = true;
      current();
      append(head, legacyIntent(plan, prior), legacyPrepared, expires - 30000);
      const next = observeSession();
      assert.ok(next.dev === head.dev && next.ino === head.ino &&
        next.size === head.size + Buffer.byteLength(JSON.stringify(next.rows.at(-1)) + '\n'));
      head = next;
      current();
      verifyPrefix();
      busy = false;
      return true;
    } catch {
      failed = true;
      throw new Error('ERP_LEGACY_PREPARATION_HOLD');
    }
  }
  function record(service, id) {
    try {
      assert.ok(!busy && !failed && head !== initial && index < plan.readers.length);
      busy = true;
      const item = plan.readers[index];
      assert.ok(service === item.service && digest(id) && !ids.has(id));
      const {previousId, configHash} = item;
      const details = {decision, reference, inventorySha256, service, previousId, id, configHash};
      current();
      append(head, details, event, expires - 30000);
      const next = observeSession();
      assert.ok(next.dev === head.dev && next.ino === head.ino && next.rows.length === head.rows.length + 1);
      assert.deepEqual(next.rows.slice(0, -1), head.rows);
      const at = next.rows.at(-1).at;
      assert.ok(Date.parse(at) >= Date.parse(head.rows.at(-1).at) && Date.parse(at) < expires - 30000);
      const row = {sequence: head.rows.length + 1, at, deploymentId, phase, event,
        previousHash: head.previousHash, details};
      const saved = {...row, hash: hash(row)};
      assert.deepEqual(next.rows.at(-1), saved);
      assert.equal(next.size, head.size + Buffer.byteLength(JSON.stringify(saved) + '\n'));
      head = next;
      current();
      expected.set(service, id);
      verifyPrefix();
      ids.add(id);
      index++;
      busy = false;
      return true;
    } catch {
      failed = true;
      throw new Error('ERP_LEGACY_CREATION_RECORD_HOLD');
    }
  }
  // For the owner's independent journal comparison. Never mutate the
  // signed initial snapshot or accept a caller-selected replacement head.
  function snapshot() {
    assert.ok(!busy);
    current();
    return structuredClone(head);
  }
  const recorder = Object.freeze({record, snapshot});
  let attempted = false;
  async function restoreVacant(transition) {
    // Only the independently authorized recovery owner can invoke this
    // closure. Neither a diagnostic nor the original stage approval suffices.
    assert.ok(!attempted && !busy && head !== initial && index === 0 && transition.plan === plan);
    attempted = true;
    current();
    await vacate(transition, () => {
      assert.ok(!busy && index === 0);
      current();
      verifyPrefix();
    });
    current();
    await withLegacySubmit({transition, recorder, before:initial, inventory, prior, checkLiveHost});
    current();
    verifyPrefix();
    assert.equal(index, plan.readers.length);
  }
  return Object.freeze({prepare, restoreVacant, snapshot});
}

const socket = '/var/run/docker.sock';
const failure = () => new Error('ERP_LEGACY_SUBMIT_HOLD');
function check(ok) { if (!ok) throw failure(); }

function socketIdentity() {
  const stat = fs.lstatSync(socket, {bigint:true});
  check(stat.isSocket() && stat.uid === 0n && !(stat.mode & 0o002n));
  return [stat.dev, stat.ino];
}

// Owner only, after prepare() and captureBefore(). serverApiVersion is the
// live Engine Server.APIVersion on this socket, never the Compose version.
// Only the sealed transition receives submit. No transport is returned.
async function vacate(transition, guard) {
    const identity = socketIdentity();
    const staged = transition.plan.readers.filter(item => ['created','drained'].includes(item.state));
    let position = 0, accepting = true;
    function guardRemoval() {
      assert.ok(accepting);
      assertProtectedLock(repository);
      guard();
      assert.deepEqual(socketIdentity(), identity);
    }
    try {
      await transition.captureBefore(item => {
        guardRemoval();
        assert.ok(item === staged[position] && digest(item.observedId) &&
          (item.state === 'created' || (command==='enrolled-rollback-carriers' &&
            phase==='RELEASE_STARTED' && item.state==='drained')));
        const reply = execFileSync('/usr/bin/docker', ['--host=unix://' + socket, 'container', 'rm', item.observedId],
          {cwd:'/', encoding:'ascii', env:{PATH:'/usr/bin:/bin', LC_ALL:'C'},
            stdio:['ignore','pipe','ignore'], timeout:12000, maxBuffer:128});
        guardRemoval();
        assert.equal(reply, item.observedId + '\n');
        position++;
        return item.observedId;
      });
      guardRemoval();
      assert.equal(position, staged.length);
    } finally {
      accepting = false;
    }
}

const enrolledSubmit = Symbol();

async function withLegacySubmit({transition, recorder, before, inventory, prior,
  checkLiveHost, mode}) {
  let active = false;
  try {
    const {plan} = transition;
    check(repository === '/opt/sabalanerp' && process.platform === 'linux' && process.geteuid() === 0 &&
      Object.isFrozen(transition) && Object.isFrozen(recorder) && Object.isFrozen(plan) &&
      Object.isFrozen(plan.readers));
    const owner = process.pid;
    const initial = structuredClone(before.rows);
    const expires = Date.parse(initial.at(-1).details.leaseExpiresAt);
    const recorded = new Map();
    let identity;
    function current() {
      check(active && process.pid === owner && checkLiveHost() === true);
      assertProtectedLock(repository);
      const {rows} = recorder.snapshot();
      const prefix = mode === enrolledSubmit ? recorder.prefix() : legacyJournalPrefix({plan, inventory, prior, before:initial, rows});
      check(same(prefix, recorded) && Date.now() + 30000 < expires);
      const observed = socketIdentity();
      if (!identity) identity = observed;
      check(same(identity, observed));
    }

    function engineVersion() {
      current();
      const value = execFileSync('/usr/bin/docker', ['--host=unix://' + socket, 'version',
        '--format', '{{.Server.APIVersion}}'], {cwd:'/', encoding:'ascii', env:{PATH:'/usr/bin:/bin', LC_ALL:'C'},
        stdio:['ignore','pipe','ignore'], timeout:5000, maxBuffer:64});
      current();
      check(/^1\.[1-9][0-9]{0,2}\n$/.test(value));
      return value.trim();
    }
    let pending, serverApiVersion;
    function submit(service, bytes) {
      let output;
      try {
        check(active && !pending && recorded.size < plan.readers.length);
        const item = plan.readers[recorded.size];
        check(item.service === service && /^(backend|backend-api-[a-f0-9]{48})$/.test(service) &&
          Buffer.isBuffer(bytes) && !types.isSharedArrayBuffer(bytes.buffer) && bytes.length > 0);
        check(engineVersion() === serverApiVersion);
        checkLegacySlots(plan, inventory, recorded);
        pending = service;
        const name = 'sabalanerp-' + service + '-1';
        const url = 'http://localhost/v' + serverApiVersion + '/containers/create?name=' + name;
        current();
        // Keep the entire transport timeout inside the original lease margin.
        const timeout = Math.min(12000, expires - Date.now() - 30000);
        check(Number.isSafeInteger(timeout) && timeout > 0);
        const result = spawnSync('/usr/bin/curl', [
          '--disable', '--silent', '--noproxy', '*', '--proto', '=http',
          '--unix-socket', socket, '--http1.1', '--connect-timeout', '3', '--max-time', '10',
          '--max-filesize', '4096', '--request', 'POST', '--header', 'Content-Type: application/json',
          '--header', 'Expect:', '--data-binary', '@-', '--write-out', '%{http_code}', '--', url,
        ], {
          cwd: '/', env: {PATH:'/usr/bin:/bin', LC_ALL:'C'}, input:bytes,
          stdio:['pipe','pipe','ignore'], timeout, killSignal:'SIGKILL', maxBuffer:4099,
        });
        output = result.stdout;
        check(!result.error && result.status === 0 && result.signal === null &&
          Buffer.isBuffer(output) && output.length > 3 && output.length <= 4099 &&
          output.toString('latin1', output.length - 3) === '201');
        current();
        // legacyEngineResponse owns and wipes this private copy.
        const body = Buffer.alloc(output.length - 3);
        output.copy(body, 0, 0, body.length);
        return {status:201, body};
      } catch {
        active = false;
        throw failure();
      } finally {
        if (Buffer.isBuffer(output)) output.fill(0);
      }
    }

    function record(service, id) {
      check(active && typeof pending === 'string' && pending === service && !recorded.has(service));
      current();
      check(recorder.record(service, id) === true);
      recorded.set(service, id);
      current();
      pending = undefined;
      return true;
    }

    active = true;
    current();
    serverApiVersion = engineVersion();
    await transition.withCreationInputs(submit, record);
    await checkLegacyReplayNames(plan, inventory, recorded, transition.recheck);
    current();
    check(!pending && recorded.size === plan.readers.length);
  } catch {
    throw failure();
  } finally {
    active = false;
  }
}

// Never export the recovery reference, challenge or proof. The launcher
// releases only a classification after rechecking FD 9 and all executable pins.
let inspection;
function checkEarlyObservation(result, cut) {
  const { status, staged, operationId, reviewOperationId, journalAnchor, storedReference } = result;
  assert.ok(['no-registration', 'started-incomplete', 'storage-incomplete', 'stored-unsealed'].includes(status));
  assert.ok(typeof staged === 'boolean' && result.generation === 0 && result.recoveryReference === null);
  if (phase === 'REMOTE_CHECKPOINT_VERIFIED') assert.ok(!staged && status === 'no-registration');
  if (status === 'no-registration') assert.ok(operationId === null && journalAnchor === null);
  else assert.ok(staged && digest(operationId) && digest(journalAnchor) && operationId !== reviewOperationId);
  if (status === 'stored-unsealed') {
    assert.ok(digest(storedReference) && storedReference !== cut.details.legacyCheckpoint);
  } else assert.equal(storedReference, null);
  assert.ok(!stat(pointer) && !stat(path.join(reports, 'biometric-registry.prepared.json')));
  const root = stat(registryRoot);
  if (staged) {
    assert.ok(root?.isDirectory() && fs.realpathSync(registryRoot) === registryRoot && !fs.readdirSync(registryRoot).length);
  } else assert.ok(!root);
}

function maintenanceGuard(before, expires) {
  // Check both public origins without changing ingress. Recheck the same
  // heartbeat after network waits, including the final executable pin check.
  const envFile = path.join(repository, 'deploy/.env.prod');
  const settings = () => readPinnedContent(envFile, undefined, { maximum: 1024 ** 2 }).toString('utf8');
  const original = settings();
  function verifyMaintenance() {
    assert.ok(settings() === original);
    for (const key of ['DOMAIN', 'INQUIRY_DOMAIN']) {
      const lines = original.split(/\r?\n/).filter(line => line.startsWith(key + '='));
      assert.equal(lines.length, 1);
      const domain = lines[0].slice(key.length + 1);
      assert.match(domain, /^[a-z0-9.-]+$/i);
      const code = execFileSync('/usr/bin/curl', ['--disable', '--noproxy', '*', '--proto', '=https',
        '--connect-timeout', '5', '--max-time', '12', '-sS', '-o', '/dev/null', '-w', '%{http_code}',
        '--', 'https://' + domain + '/'], { env: { PATH: '/usr/bin:/bin' }, timeout: 13000,
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      assert.equal(code, '503');
    }
    assert.deepEqual(observeSession(), before);
    assert.ok(expires > Date.now() + 30000);
  }
  return verifyMaintenance;
}

async function installationUnderHold() {
  const early = command === 'inspect-early-installation';
  const repairing = command === 'reconcile-installation-pointer';
  const approvalSha256 = process.argv[9];
  assert.ok(process.argv.length === (repairing ? 10 : 9) && repository === '/opt/sabalanerp' &&
    sessionPath === path.join(reports, 'active-deployment-session.json') &&
    (phase === 'MUTATION_STARTED' || (early && phase === 'REMOTE_CHECKPOINT_VERIFIED')) &&
    valid(deploymentId) && valid(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
  const { before, cut, expires, completion, rollbackReleaseSetSha256 } = installationCut(false, !early && !repairing);
  const verifyMaintenance = maintenanceGuard(before, expires);
  verifyMaintenance();
  const controller = await import('./biometric-registry-controller.mjs');
  const identity = { repository, sessionPath, deploymentId, releaseId, targetCommit, phase, command };
  // Only a sealed inspection may observe a crash between link and unlink.
  // Never relax enrollment(), or accept the temporary name for a write.
  let readGenerationOne, initialPointer;
  if (command === 'inspect-installation') {
    const { configurationState } = await import('./biometric-registry-state.mjs');
    readGenerationOne = configurationState(reports).inspectGenerationOne;
    initialPointer = readGenerationOne();
  }
  let result;
  if (repairing) {
    // The pinned owner must re-establish pointer-pending from the sealed
    // preparation, completed journal, published member and both backups.
    // Only its fresh pointer-recovery decision may create the absent pointer.
    assert.ok(digest(approvalSha256) && approvalSha256 !== before.rows[0].details.maintenanceImages.planSha256 &&
      !stat(pointer) && stat(path.join(reports, 'biometric-registry.prepared.json'))?.isFile());
    result = await controller.reconcileBiometricInstallationPointer(
      Object.freeze({ ...identity, action: 'reconcile', approvalSha256 }));
    assert.equal(result.status, 'committed');
  } else {
    const inspect = early ? controller.inspectEarlyBiometricInstallation : controller.inspectBiometricInstallation;
    result = await inspect(Object.freeze({ ...identity, action: 'verify' }));
  }
  const { status, installation, heartbeat, operationId, reviewOperationId, journalAnchor,
    generation, recoveryReference, preparedReference, expiresAt } = result;
  assert.ok(Object.isFrozen(result) && installation === cut.hash && heartbeat === before.previousHash &&
    digest(reviewOperationId) && Number.isSafeInteger(expiresAt) && expiresAt <= expires && expiresAt > Date.now());
  const committed = status === 'committed';
  const evidencePending = status === 'pointer-evidence-pending';
  if (early) {
    checkEarlyObservation(result, cut);
  } else {
    assert.ok(['sealed-absent', 'published-pending', 'pointer-pending', 'pointer-evidence-pending', 'committed'].includes(status) &&
      [operationId, journalAnchor, preparedReference].every(digest) &&
      operationId !== reviewOperationId && preparedReference !== cut.details.legacyCheckpoint);
    const hasPointer = committed || evidencePending;
    assert.equal(generation, hasPointer ? 1 : 0);
    assert.equal(recoveryReference, hasPointer ? preparedReference : null);
    if (evidencePending) {
      assert.ok(command === 'inspect-installation' && !completion && initialPointer &&
        digest(result.evidenceOperationId) && result.evidenceOperationId !== reviewOperationId);
      assert.equal(result.linkedTemporary, Boolean(initialPointer.pending));
      if (result.linkedTemporary) assert.notEqual(result.evidenceOperationId, operationId);
      assert.deepEqual(initialPointer.value, { generation, recoveryReference });
    }
    assert.equal(Object.hasOwn(result, 'stagedFleetSha256'), Boolean(completion));
    assert.equal(Object.hasOwn(result, 'completionHash'), Boolean(completion));
    assert.equal(Object.hasOwn(result, 'legacyCheckpoint'), Boolean(completion));
    if (completion) {
      assert.ok(committed && completion.phase === phase && completion.sequence > cut.sequence &&
        digest(completion.details.independentReadback) && initialPointer?.pending === null);
      assert.equal(result.completionHash, completion.hash);
      assert.equal(result.legacyCheckpoint, cut.details.legacyCheckpoint);
      assert.deepEqual(completion.details, { format: 'sabalan-biometric-installation-completed/v1',
        releaseId, targetCommit, installation, operationId, generation, recoveryReference, journalAnchor,
        independentReadback: completion.details.independentReadback });
    }
  }
  verifyMaintenance();
  inspection = () => {
    assert.deepEqual(observeSession(), before);
    assert.equal(rollbackBinding(before.rows[0].details), rollbackReleaseSetSha256);
    if (early) checkEarlyObservation(result, cut);
    else if (evidencePending) assert.deepEqual(readGenerationOne(), initialPointer);
    else if (committed) {
      if (completion) assert.deepEqual(readGenerationOne(), initialPointer);
      assert.deepEqual(enrollment(), { generation, recoveryReference });
    }
    else assert.ok(!stat(pointer));
    assert.ok(expires > Date.now() + 30000 && expiresAt > Date.now() + (early || repairing ? 30000 : 0));
    // Only a verified completion binds the staged fleet. A committed pointer
    // alone (including a repaired pointer) supplies no handoff.
    let enrolled;
    if (completion) {
      assert.ok(command === 'inspect-installation' && phase === 'MUTATION_STARTED' && committed &&
        generation === 1 && digest(result.stagedFleetSha256) && digest(recoveryReference));
      enrolled = Object.freeze({ stagedFleetSha256: result.stagedFleetSha256,
        completionHash: completion.hash, recoveryReference });
    }
    return { status, enrolled };
  };
}

export function releaseInstallationResult() {
  assert.ok(['inspect-installation', 'inspect-early-installation', 'reconcile-installation-pointer'].includes(command) && !process.exitCode && inspection);
  const read = inspection;
  inspection = undefined;
  const { status, enrolled } = read();
  process.stdout.write(status);
  // Same-process observation only. No capability survives the host lease.
  return enrolled;
}

// Required extension to the pinned host owner. The host must authenticate
// this descriptor against the signed gate's recoveryHandoff and verify the
// actual executables and independent custody before returning it. No CLI,
// environment, session or locally generated manifest supplies that authority.
async function recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor) {
  // The host brackets this single verification with two live ownership
  // reads. Use the proof returned by that same verification.
  const proof = await owner.readVerifiedRecoveryHandoff();
  const { recoveryHandoff, manifest, expiresAt } = proof;
  assert.ok(digest(recoveryHandoff) && Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
  assert.deepEqual(proof.request, request);
  assert.ok(expiresAt > Date.now() + 30000);
  assert.equal(proof.rollbackReleaseSetSha256, rollbackReleaseSetSha256 ?? null);
  const keys = ['custody', 'earlyRecovery', 'interruptionRecovery', 'carrierStaging',
    'generationOneHandoff', 'enrolledRollback', 'publicationGates'];
  const expected = { format: 'sabalan-biometric-recovery-handoff/v1', maintenanceSha256: request.maintenanceSha256 };
  for (const key of keys) {
    assert.ok(digest(manifest[key]));
    expected[key] = manifest[key];
  }
  assert.deepEqual(manifest, expected);
  assert.equal(hash(expected), recoveryHandoff);
  assert.equal(await owner.assertOwnership(), true);
  // The host derives these independently. Never send either digest as an
  // extra request field, or substitute the manifest hash for live recovery.
  const closureSha256 = predecessor?.closureSha256;
  if (predecessor) {
    assert.ok(digest(proof.recoveryReadySha256));
    assert.equal(proof.closureSha256, closureSha256);
  }
  return Object.freeze({ recoveryHandoff, expiresAt, closureSha256,
    ...(request.command === 'installation-drain-recover' ? {executorSha256:manifest.earlyRecovery} : {}),
    recoveryReadySha256: proof.recoveryReadySha256 });
}

const inventoryEvent = 'biometric-reader-inventory';

const drainEvent = 'biometric-readers-drained';
const coordination = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
const bytesDigest = value => createHash('sha256').update(value).digest('hex');

// backend-runtime-owner.py encode(): sorted object fields at every level,
// compact ASCII JSON and exactly one LF. Native claims use integer numbers.
// Compare the full wire bytes before projecting a terminal record to ACTIVE.
function nativeClaimBytes(claim) {
  const json = JSON.stringify(claim, (_, value) => {
    if (typeof value === 'number') assert.ok(Number.isSafeInteger(value));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return Buffer.from(json.replace(/[\u007f-\uffff]/g,
    unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
}

function readerClaim(buildId, priorWorker, closed, retiredApi) {
  const directory = buildId ? path.join(coordination, 'erp-api', bytesDigest(buildId)) : coordination;
  const file = path.join(directory, 'deployment-runtime-native.json');
  const bytes = readPinnedContent(file, undefined, { maximum: 16384 });
  const claim = JSON.parse(bytes);
  assert.ok(nativeClaimBytes(claim).equals(bytes));
  assert.ok((stat(file).mode & 0o7777) === 0o600 && claim.format === 'sabalan-runtime-native/v1' &&
    claim.role === (buildId ? 'erp-api' : 'standalone') &&
    claim.phase === (closed ? 'QUIESCENT' : 'ACTIVE') && claim.initialDatabase.name === 'sabalanerp' &&
    /^[a-f0-9]{48}$/.test(claim.instanceId) && claim.namespace === 'sabalan-rt-' + claim.instanceId);
  if (buildId) assert.ok(claim.buildId === buildId && claim.workerSha256 === priorWorker);
  let active = bytesDigest(bytes);
  if (closed) {
    assert.ok(claim.nativeReaped === true && claim.databaseQuiet === true && claim.nativeStatus === 0 &&
      typeof claim.stoppedBySignal === 'boolean' && digest(claim.activeClaimSha256));
    const predecessor = { ...claim, phase: 'ACTIVE' };
    for (const key of ['nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal', 'activeClaimSha256'])
      delete predecessor[key];
    if (retiredApi) retiredApi(claim);
    active = bytesDigest(nativeClaimBytes(predecessor));
    assert.equal(active, claim.activeClaimSha256);
  }
  if (!buildId) assert.equal(active, priorWorker);
  // prepareInstallationReaders hashes the parsed QUIESCENT object without LF.
  return { active, terminal: closed ? hash(claim) : null };
}

function beforeReaderDrain(capturing) {
  const before = observeSession();
  const { rows } = before;
  const first = rows[0].details;
  assert.ok(!Object.hasOwn(first, 'protectedConfigurationRequired') && !Object.hasOwn(first, 'protectedConfiguration'));
  const transitions = rows.filter(row => row.event === 'phase-transition');
  assert.equal(transitions.at(-1).phase, 'TRAFFIC_BLOCKED');
  assert.equal(transitions.filter(row => row.phase === 'TRAFFIC_BLOCKED').length, 1);
  assert.ok(rows.every(row => ['PREFLIGHT', 'LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED'].includes(row.phase) &&
    row.event !== drainEvent && row.event !== receipt && !row.event.startsWith('biometric-installation-')));
  assert.equal(rows.filter(row => row.event === inventoryEvent).length, capturing ? 0 : 1);
  assert.equal(rows.at(-1).event, 'lease-heartbeat');
  const expires = Date.parse(rows.at(-1).details.leaseExpiresAt);
  assert.ok(expires > Date.now() + 30000);
  return { before, expires, rollbackReleaseSetSha256: rollbackBinding(first) };
}

function readerMountsSha256(mounts) {
  return hash(mounts.map(m => {
    assert.ok(typeof m.Type === 'string' && typeof m.Destination === 'string' && typeof m.RW === 'boolean');
    return hash([m.Type, m.Name ?? null, m.Source ?? null, m.Destination, m.RW, m.Mode ?? null, m.Propagation ?? null]);
  }).sort());
}

const inspectInterruptedDrain = Symbol('inspect-interrupted-drain');

// Keep Docker inspect output in memory only. Persist no environment, command,
// mount paths, credentials or runtime claim bytes, even on a failed census.
async function readerInventory(request, rollbackReleaseSetSha256, guard, recorded = null, closed = false, originalWorker = null, recoveryCut = null) {
  const recovering = originalWorker !== null;
  if (recovering) assert.ok(digest(originalWorker) && closed instanceof Set);
  // Preserve the original inventory hash without replacing the live request
  // heartbeat used by the guard and independent drain decision.
  if (recorded) assert.ok(digest(recorded.heartbeat) && recorded.heartbeat !== request.heartbeat);
  const inventoryHeartbeat = recorded ? recorded.heartbeat : request.heartbeat;
  // During an ordered drain, only the exact prefix already stopped may
  // have terminal claims. All remaining identities must still be live.
  const blockedDeployment = phase === 'TRAFFIC_BLOCKED' && command.startsWith('installation-') ? deploymentId : undefined;
  const stopped = closed === true ? new Set(recorded.carriers.map(row => row.id)) :
    closed === false || closed === inspectInterruptedDrain ? new Set() : closed;
  const isStopped = row => stopped.has(row.Id);
  const { verifyRetiredApi } = await import('./erp-frontend-slots.mjs');
  const { BrowserRoutingStore } = await import('./browser-routing-store.mjs');
  const { compileBrowserApiBindings, erpApiService } = await import('./browser-release-routing.mjs');
  const { erpWorkerSha256, verifyErpApiCarrier, verifyApiSlotInventory, closedPredecessor } = await import('./erp-api-carrier.mjs');
  const routing = new BrowserRoutingStore({ directory: path.join(repository, '.deploy-state/erp-blue-green/publications') });
  const docker = args => execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, timeout: 10000, maxBuffer: 16 * 1024 ** 2,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const census = () => {
    const ids = docker(['ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
      '--filter', 'label=com.docker.compose.oneoff=False']).trim().split(/\s+/).sort();
    assert.ok(ids.length && ids.every(digest) && new Set(ids).size === ids.length);
    return ids;
  };
  await guard();
  const head = await routing.readPublication();
  const history = await routing.readErpFrontendHistory();
  const { builds, apiBindings, current, legacy } = head.registry;
  const owners = compileBrowserApiBindings(Object.fromEntries(builds.map(build => [build.id, build])), apiBindings);
  assert.ok(digest(head.publicationSha256) && Object.hasOwn(owners, current.erp) && Object.hasOwn(owners, legacy.erp) &&
    (head.rollbackBuildId === null || Object.hasOwn(owners, head.rollbackBuildId)));
  const ids = census();
  const all = JSON.parse(docker(['inspect', '--type=container', ...ids]));
  assert.deepEqual(all.map(row => row.Id).sort(), ids);
  const serviceOf = row => row.Config.Labels['com.docker.compose.service'];
  const rows = new Map();
  for (const row of all) {
    const service = serviceOf(row);
    assert.ok(!row.Config.Env?.some(line => line.startsWith('BIOMETRIC_WORKSTATION_REGISTRY_DIR=')));
    if (service !== 'backend' && !service.startsWith('backend-api-')) {
      assert.ok(!row.Config.Env?.some(line => ['BACKEND_RUNTIME_ROLE=erp-api', 'BACKEND_RUNTIME_ROLE=standalone'].includes(line)));
      continue;
    }
    assert.ok(!rows.has(service) && row.Name === '/sabalanerp-' + service + '-1' &&
      !row.State.Restarting && !row.State.Paused && !row.State.OOMKilled && !row.HostConfig.Privileged);
    if (closed === inspectInterruptedDrain) {
      assert.ok(row.State.Restarting === false && row.State.Paused === false && row.State.OOMKilled === false &&
        row.State.Dead === false && row.State.Error === '');
      if (row.State.Status === 'exited') stopped.add(row.Id);
    }
    if (recovering) {
      assert.ok(row.State.Dead === false && row.State.Error === '' && row.State.Restarting === false &&
        row.State.Paused === false && row.State.OOMKilled === false && row.HostConfig.RestartPolicy.Name === 'unless-stopped');
      if (isStopped(row)) {
        const { assertServingContext, nativeApiSlotBind, configuredRetainedWorker } = await import('./erp-api-carrier.mjs');
        assertServingContext(row);
        const env = row.Config.Env;
        const values = key => env.filter(line => line.startsWith(key + '=')).map(line => line.slice(key.length + 1));
        assert.deepEqual(values('SABALAN_DATABASE_TRANSPORT'), ['native-postgres-v1']);
        assert.deepEqual(row.Config.Cmd, ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']);
        if (row.Config.Entrypoint !== null) assert.deepEqual(row.Config.Entrypoint, ['docker-entrypoint.sh']);
        const worker = service === 'backend';
        const volume = row.Mounts.filter(m => m.Destination === '/app/recovery-coordination');
        assert.ok(volume.length === 1 && volume[0].Type === 'volume' && volume[0].Source === coordination &&
          volume[0].Name === 'sabalanerp_recovery_coordination' && volume[0].RW === worker);
        const bind = (destination, source, writable) => {
          const matches = row.Mounts.filter(m => m.Destination === destination);
          assert.ok(matches.length === 1 && matches[0].Type === 'bind' && matches[0].Source === source &&
            matches[0].RW === writable && (matches[0].Propagation === 'rprivate' ||
              (writable && nativeApiSlotBind(matches[0],service))) && fs.realpathSync(source) === source);
        };
        bind('/run/sabalan-postgres', '/run/sabalan-postgres', false);
        if (worker) {
          assert.ok(!values('BACKEND_RUNTIME_ROLE').length ||
            (values('BACKEND_RUNTIME_ROLE').length === 1 && values('BACKEND_RUNTIME_ROLE')[0] === 'standalone'));
          bind('/run/sabalan-runtime', path.join(repository, 'deploy/runtime-peer'), false);
        } else {
          const reader = recorded.readers.find(item => item.service === service);
          const slot = bytesDigest(reader.buildId);
          assert.deepEqual(values('BACKEND_RUNTIME_ROLE'), ['erp-api']);
          assert.deepEqual(values('ERP_API_BUILD_ID'), [reader.buildId]);
          assert.deepEqual(values('ERP_API_IMAGE'), [reader.image]);
          // Starting an existing container does not rewrite its environment.
          const original = recoveryCut.inventory.carriers.find(carrier => carrier.id === row.Id && carrier.service === service);
          assert.deepEqual(values('ERP_API_WORKER_SHA256'), [configuredRetainedWorker(original, originalWorker)]);
          if (recorded.priorWorker !== originalWorker) assert.equal(row.Config.Hostname, row.Id.slice(0, 12));
          bind('/run/sabalan-api-grants', '/var/lib/sabalan-blue-green/api-grants/' + slot, false);
          bind('/app/recovery-coordination/erp-api/' + slot, path.join(coordination, 'erp-api', slot), true);
        }
      }
    }
    if (recovering || command === 'installation-drain' || closed === inspectInterruptedDrain) {
      assert.ok(['', 'SIGTERM', 'TERM', '15'].includes(row.Config.StopSignal ?? '') &&
        row.HostConfig.AutoRemove === false && ['no', 'unless-stopped'].includes(row.HostConfig.RestartPolicy.Name));
    }
    if (isStopped(row)) assert.ok(row.State.Status === 'exited' && row.State.Running === false &&
      row.State.Pid === 0 && row.State.ExitCode === 0 && !row.State.Error && Number.isFinite(Date.parse(row.State.FinishedAt)));
    else assert.ok(row.State.Status === 'running' && row.State.Running && row.State.Pid > 1 &&
      (row.State.Health?.Status === 'healthy' || (blockedDeployment && (row.State.Health?.Status === 'unhealthy' ||
        (recoveryCut?.terminals.has(row.Id) && row.State.Health?.Status === 'starting')) &&
        closedPredecessor({service,id:row.Id,image:row.Image,health:'maintenance-closed'}))));
    rows.set(service, row);
  }
  const backend = rows.get('backend');
  const session = JSON.parse(readPinnedContent(sessionPath, undefined, { maximum: 1024 ** 2 }));
  assert.equal(session.maintenanceImages.planSha256, request.maintenanceSha256);
  assert.equal(backend.Image, session.rollbackReleaseSet.backend);
  const priorWorker = isStopped(backend) ? recorded.priorWorker : erpWorkerSha256(backend);
  const claims = new Map([['backend', readerClaim(null, priorWorker, isStopped(backend))]]);
  assert.ok(digest(priorWorker) && /^sha256:[a-f0-9]{64}$/.test(session.controlImage));
  const expected = new Set(['backend']);
  const readers = Object.values(owners).map(binding => {
    const service = erpApiService(binding);
    const row = rows.get(service);
    assert.equal(row.Image, binding.image);
    if (service !== 'backend') {
      assert.ok(!expected.has(service));
      const addresses = row.Config.Env.filter(line => line.startsWith('ERP_API_EDGE_IPV4='));
      assert.equal(addresses.length, 1);
      if (!isStopped(row)) {
        const recoveryScope = recoveryCut?.terminals.has(row.Id) ? {
          heartbeat: request.heartbeat, inventorySha256: recoveryCut.inventorySha256,
          recoveryIntentSha256: recoveryCut.recoveryIntentSha256, workerSha256: priorWorker,
          previousSha256: recoveryCut.terminals.get(row.Id),
        } : undefined;
        verifyErpApiCarrier({ row, binding, blockedDeployment, recoveryScope,
          workerSha256: priorWorker, edgeAddress: addresses[0].split('=')[1] });
      }
      // A stopped API's terminal claim still belongs to the drained Worker.
      const claimWorker = recovering && isStopped(row) ? originalWorker : priorWorker;
      claims.set(service, readerClaim(binding.buildId, claimWorker, isStopped(row),
        claim => verifyRetiredApi(binding, recorded.carriers.find(c => c.service === service).id, row, claim)));
      expected.add(service);
    }
    return { service, buildId: binding.buildId, image: binding.image };
  });
  assert.deepEqual([...rows.keys()].sort(), [...expected].sort());
  const slots = path.join(coordination, 'erp-api');
  const expectedSlots = readers.filter(reader => reader.service !== 'backend').map(reader => bytesDigest(reader.buildId)).sort();
  if (stat(slots)) {
    assert.equal(fs.realpathSync(slots), slots);
    verifyApiSlotInventory(slots,expectedSlots);
  } else assert.equal(expectedSlots.length, 0);
  const carriers = [...expected].sort().map(service => {
    const row = rows.get(service);
    return { service, id: row.Id, image: row.Image, status: row.State.Status,
      health: !isStopped(row) && blockedDeployment && row.State.Health.Status !== 'healthy' ?
        'maintenance-closed' : row.State.Health?.Status ?? null,
      activeClaimSha256: claims.get(service).active,
      instanceSha256: hash([row.State.Pid, row.State.StartedAt, row.RestartCount]),
      lifetimeSha256: hash([row.State.StartedAt, row.RestartCount]), mountsSha256: readerMountsSha256(row.Mounts) };
  });
  assert.deepEqual(census(), ids);
  assert.deepEqual(await routing.readPublication(), head);
  assert.deepEqual(await routing.readErpFrontendHistory(), history);
  await guard();
  const observed = { format: 'sabalan-biometric-reader-inventory/v1', deploymentId, releaseId, targetCommit,
    maintenanceSha256: request.maintenanceSha256, heartbeat: inventoryHeartbeat, rollbackReleaseSetSha256,
    publicationSha256: head.publicationSha256, rollbackBuildId: head.rollbackBuildId, priorWorker,
    previousBackend: backend.Image, candidateBackend: session.controlImage, readers, carriers };
  if (command === 'pc03-preflight') {
    assert.ok(!closed && !recorded && !recovering);
    return {inventory:observed, rows:[...rows.values()]};
  }
  if (!closed) return observed;
  assert.equal(carriers.filter(row => stopped.has(row.id)).length, stopped.size);
  const identity = snapshot => ({ ...snapshot, carriers: snapshot.carriers.map(row => {
    if (!stopped.has(row.id)) return row;
    const { status, health, instanceSha256, ...rest } = row;
    return rest;
  }) });
  assert.deepEqual(identity(observed), identity(recorded));
  if (recovering && recorded.priorWorker !== originalWorker) {
    // Recheck the independently reviewed Worker after the asynchronous
    // routing and lease reads. A retained ACTIVE file alone proves no PID.
    const expectedWorker = recorded.carriers.find(row => row.service === 'backend');
    const live = JSON.parse(docker(['inspect', '--type=container', expectedWorker.id]));
    assert.equal(live.length, 1);
    const [current] = live;
    assert.ok(!isStopped(current) && current.Id === expectedWorker.id && current.Name === backend.Name &&
      current.Image === recorded.previousBackend && current.Image === expectedWorker.image &&
      current.State.Status === 'running' && current.State.Running === true && current.State.Pid > 1 &&
      current.State.Paused === false && current.State.Restarting === false && current.State.Dead === false &&
      current.State.OOMKilled === false && current.State.Error === '' &&
      hash([current.State.Pid, current.State.StartedAt, current.RestartCount]) === expectedWorker.instanceSha256 &&
      readerMountsSha256(current.Mounts) === expectedWorker.mountsSha256 &&
      expectedWorker.activeClaimSha256 === recorded.priorWorker);
    const native = JSON.parse(readPinnedContent(path.join(coordination, 'deployment-runtime-native.json'),
      recorded.priorWorker, { maximum: 16384 }));
    assert.ok(!['onlineScope', 'onlineLocks', 'captureGate'].some(key => Object.hasOwn(native, key)));
    assert.deepEqual(native.connection, { host: '/run/sabalan-postgres', port: 5432, user: 'sabalan_application_runtime' });
    // erpWorkerSha256 verifies the live guardian, PID namespace, birth,
    // cgroup, health and the exclusive FD9 lock against the native claim.
    assert.equal(erpWorkerSha256(current), recorded.priorWorker);
    assertProtectedLock(repository);
  }
  if (recovering || closed === inspectInterruptedDrain) {
    // Keep service-to-claim association even when only some APIs have exited.
    return carriers.filter(row => stopped.has(row.id)).map(row => ({
      id: row.id, terminal: claims.get(row.service).terminal, finished: Date.parse(rows.get(row.service).State.FinishedAt),
    }));
  }
  // Match prepareInstallationReaders' standalone-first order.
  const terminalClaims = [claims.get('backend').terminal, ...readers.filter(row => row.service !== 'backend')
    .map(row => claims.get(row.service).terminal)];
  if (request.command !== 'installation-stage') return terminalClaims;
  assert.ok(command === request.command && closed === true && phase === 'MUTATION_STARTED');
  const { registryTarget } = await import('./biometric-registry-binding.mjs');
  await guard();
  const definitions = stoppedReaderDefinitions(rows, recorded, claims, registryTarget);
  await guard();
  return { terminalClaims, definitions };
}

// Only project fields needed to compare the drained and dormant fleets.
// Never hand the stager raw inspect rows, environment values or arbitrary
// labels. The private configuration and recovery owner remain indispensable.
function stoppedReaderDefinitions(rows, inventory, claims, registryTarget) {
  const cmd = Object.freeze(['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']);
  const registry = Object.freeze({ type: 'bind', source: registryRoot, target: registryTarget,
    read_only: true, bind: Object.freeze({ create_host_path: false, propagation: 'rprivate' }) });
  const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
  const definitions = inventory.carriers.map(old => {
    const row = rows.get(old.service);
    const { Config: config, HostConfig: host } = row;
    const worker = old.service === 'backend';
    const reader = inventory.readers.find(item => item.service === old.service);
    assert.ok(row.Id === old.id && row.Image === old.image && row.State.Status === 'exited' &&
      row.State.Dead === false && host.AutoRemove === false && !host.PidMode && !host.Init &&
      ['no', 'unless-stopped'].includes(host.RestartPolicy.Name) && host.RestartPolicy.MaximumRetryCount === 0 &&
      (host.NetworkMode === 'sabalanerp_app_network' || (worker && host.NetworkMode === 'none')) &&
      host.PublishAllPorts === false &&
      !Object.keys(host.PortBindings ?? {}).length && hash(config.Cmd) === hash(cmd) &&
      (config.Entrypoint === null || hash(config.Entrypoint) === hash(['docker-entrypoint.sh'])) &&
      (worker ? old.image === inventory.previousBackend : reader?.image === old.image));
    const mounts = row.Mounts.map(({ Type, Name, Source, Destination, RW, Mode, Propagation }) => {
      assert.ok(['volume', 'bind'].includes(Type) && typeof Mode === 'string' &&
        [Source, Destination].every(value => typeof value === 'string' && value !== '/' &&
          path.posix.isAbsolute(value) && path.posix.resolve(value) === value) &&
        !overlaps(Source, registryRoot) && !overlaps(Destination, registryTarget));
      return Object.freeze({ Type, Name, Source, Destination, RW, Mode, Propagation });
    });
    assert.ok(new Set(mounts.map(m => m.Destination)).size === mounts.length &&
      readerMountsSha256(mounts) === old.mountsSha256);
    const prior = Object.freeze({ id: old.id, image: old.image, mounts: Object.freeze(mounts),
      mountsSha256: old.mountsSha256, lifetimeSha256: old.lifetimeSha256,
      restart: host.RestartPolicy.Name, activeClaimSha256: old.activeClaimSha256,
      terminalClaimSha256: claims.get(old.service).terminal });
    const staged = Object.freeze({ image: worker ? enrollmentWorker(inventory).image : reader.image,
      restart: 'no', status: 'created', registry });
    return Object.freeze({ service: old.service, name: row.Name, buildId: worker ? null : reader.buildId,
      network: host.NetworkMode, cmd, entrypoint: config.Entrypoint === null ? null : Object.freeze(['docker-entrypoint.sh']),
      prior, staged });
  });
  // These are stopped predecessors. The owner checks staged coverage
  // after verifying recovery, before allowing any carrier replacement.
  assert.ok(definitions.length === rows.size && definitions.some(item =>
    item.service === 'backend' && item.prior.image === inventory.previousBackend &&
    item.staged.image === inventory.previousBackend) &&
    inventory.readers.every(reader => definitions.some(item =>
      reader.service === item.service && reader.image === item.prior.image)));
  return Object.freeze(definitions);
}

function recordedReaderInventory(before, request, rollbackReleaseSetSha256) {
  const entries = before.rows.filter(row => row.event === inventoryEvent);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  const transitions = before.rows.filter(row => row.event === 'phase-transition');
  const blocks = transitions.filter(row => row.phase === 'TRAFFIC_BLOCKED');
  const drains = transitions.filter(row => row.phase === 'SERVICES_DRAINED');
  assert.equal(blocks.length, 1);
  assert.equal(drains.length, Number(phase !== 'TRAFFIC_BLOCKED'));
  const [blocked] = blocks, [drained] = drains;
  assertInstallationAppend(before.rows, entry, blocked);
  if (phase === 'TRAFFIC_BLOCKED') assert.ok(!drained);
  else assert.ok(entry.sequence < drained.sequence);
  const { inventory, inventorySha256, rollbackInventory, independentReadback } = entry.details;
  assert.ok(inventory.format === 'sabalan-biometric-reader-inventory/v1' && inventory.deploymentId === deploymentId &&
    inventory.releaseId === releaseId && inventory.targetCommit === targetCommit && inventory.heartbeat === entry.previousHash &&
    inventory.maintenanceSha256 === request.maintenanceSha256 && inventory.rollbackReleaseSetSha256 === rollbackReleaseSetSha256 &&
    hash(inventory) === inventorySha256 && digest(rollbackInventory) && digest(independentReadback));
  const closures = before.rows.filter(row => row.event === drainEvent);
  assert.equal(closures.length, drains.length);
  if (drained) {
    const [closure] = closures;
    assertInstallationAppend(before.rows, closure, entry);
    // readerClosure() and the independent issuer hash precisely this ordered
    // details object. No envelope, LF, intent fields or later heartbeat.
    assert.deepEqual(Object.keys(closure.details), ['heartbeat', 'inventorySha256', 'rollbackInventory',
      'terminalClaims', 'descendantClosureSha256', 'sqlQuietSha256', 'independentReadback']);
    assert.ok(closure.sequence > entry.sequence && closure.sequence < drained.sequence &&
      closure.details.heartbeat === closure.previousHash && closure.details.heartbeat !== inventory.heartbeat &&
      closure.details.inventorySha256 === inventorySha256 && closure.details.rollbackInventory === rollbackInventory &&
      closure.details.independentReadback !== independentReadback && inventory.carriers.length > 0 &&
      Array.isArray(closure.details.terminalClaims) && closure.details.terminalClaims.length === inventory.carriers.length &&
      new Set(closure.details.terminalClaims).size === inventory.carriers.length && closure.details.terminalClaims.every(digest) &&
      digest(closure.details.descendantClosureSha256) && digest(closure.details.sqlQuietSha256) &&
      digest(closure.details.independentReadback));
  }
  const closure = closures[0]?.details;
  return { ...entry.details, closure, closureSha256: closure && hash(closure) };
}

const drainIntentPath = () => path.join(reports, 'biometric-reader-drain-' + deploymentId + '.json');

// The intent predates closure. Its recovery pin is from the independently
// verified readiness decision, never a forecast of the eventual closure.
function drainIntentBytes(predecessor, handoff, heartbeat, executorSha256, admission) {
  const { inventory, inventorySha256, rollbackInventory } = predecessor;
  const { recoveryHandoff, recoveryReadySha256 } = handoff;
  assert.ok([heartbeat, inventorySha256, rollbackInventory, recoveryHandoff, recoveryReadySha256,
    executorSha256, admission].every(digest) && admission !== predecessor.independentReadback);
  const order = inventory.carriers.filter(row => row.service !== 'backend').map(row => row.id);
  order.push(inventory.carriers.find(row => row.service === 'backend').id);
  assert.ok(order.every(digest) && new Set(order).size === inventory.carriers.length);
  return Buffer.from(JSON.stringify({ format: 'sabalan-biometric-reader-drain/v1', deploymentId, releaseId,
    targetCommit, heartbeat, inventorySha256, rollbackInventory, recoveryHandoff, recoveryReadySha256,
    executorSha256, admission, order }) + '\n');
}

function admittedDrainIntent(predecessor, handoff, request, proof) {
  const bytes = drainIntentBytes(predecessor, handoff, request.heartbeat, proof.executorSha256, proof.independentReadback);
  assert.ok(digest(proof.drainIntentSha256));
  assert.equal(bytesDigest(bytes), proof.drainIntentSha256);
  return bytes;
}

function verifyDrainIntent(before, predecessor, handoff, request, proof) {
  const raw = readPinnedContent(drainIntentPath(), undefined, { privatePlan: true, maximum: 65536 });
  const intent = JSON.parse(raw);
  const entry = before.rows.find(row => row.event === inventoryEvent);
  const beat = before.rows.find(row => row.hash === intent.heartbeat);
  const end = predecessor.closure?.heartbeat ?? request.heartbeat;
  const closingBeat = before.rows.find(row => row.hash === end);
  assert.ok(beat?.event === 'lease-heartbeat' && beat.phase === 'TRAFFIC_BLOCKED' &&
    closingBeat?.event === 'lease-heartbeat' && closingBeat.phase === 'TRAFFIC_BLOCKED' &&
    beat.sequence > entry.sequence && beat.sequence < closingBeat.sequence);
  assert.ok(raw.equals(drainIntentBytes(predecessor, handoff, beat.hash, intent.executorSha256, intent.admission)));
  const pin = bytesDigest(raw);
  if (proof) {
    // The closure authority must attest the original admission and its exact
    // intent bytes, including the earlier heartbeat and terminating newline.
    assert.ok(digest(proof.drainIntentSha256));
    assert.equal(pin, proof.drainIntentSha256);
    assert.equal(intent.admission, proof.admission);
    assert.equal(intent.executorSha256, proof.executorSha256);
    assert.equal(intent.recoveryReadySha256, proof.recoveryReadySha256);
    assert.notEqual(intent.admission, proof.independentReadback);
  }
  return pin;
}

// Internal observation only. Never infer permission to start a container
// from this plan, an expired drain approval or a failed closure check.
const recoveryExecution = Symbol('exclusive-reader-recovery');

async function interruptedReaderRecovery(owner, request, mode) {
  assert.ok(phase === 'TRAFFIC_BLOCKED' && request.phase === phase &&
    request.command === (mode === recoveryExecution ? 'installation-drain-recover' : 'installation-drain-recovery-check') &&
    request.command === command &&
    request.repository === repository && request.sessionPath === sessionPath && request.deploymentId === deploymentId &&
    request.releaseId === releaseId && request.targetCommit === targetCommit && request.installation === null);
  const { before, expires, rollbackReleaseSetSha256 } = beforeReaderDrain(false);
  assert.equal(request.heartbeat, before.previousHash);
  const predecessor = recordedReaderInventory(before, request, rollbackReleaseSetSha256);
  const { inventory, inventorySha256, rollbackInventory } = predecessor;
  const verifyMaintenance = maintenanceGuard(before, expires);
  const guard = async () => {
    assert.equal(await owner.assertOwnership(), true);
    assertProtectedLock(repository);
    assert.deepEqual(observeSession(), before);
    assert.equal(rollbackBinding(before.rows[0].details), rollbackReleaseSetSha256);
    assert.ok(expires > Date.now() + 30000 && !stat(pointer) && !stat(registryRoot) &&
      !stat(path.join(reports, 'biometric-registry.prepared.json')));
  };
  await guard();
  const handoff = await recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor);
  assert.ok(!predecessor.closure && !handoff.closureSha256);
  const pin = verifyDrainIntent(before, predecessor, handoff, request);
  const intentIdentity = () => {
    const { dev, ino, ctimeNs } = fs.lstatSync(drainIntentPath(), { bigint: true });
    return { dev, ino, ctimeNs };
  };
  const identity = intentIdentity();
  const { order, heartbeat } = JSON.parse(readPinnedContent(drainIntentPath(), pin, { privatePlan: true, maximum: 65536 }));
  const written = Number(identity.ctimeNs / 1000000n);
  const observedAt = Date.parse(before.rows.at(-1).at);
  assert.ok(written >= Date.parse(before.rows.find(row => row.hash === heartbeat).at) && written <= observedAt);
  const snapshot = async () => {
    await guard();
    verifyMaintenance();
    const exited = await readerInventory(request, rollbackReleaseSetSha256, guard, inventory, inspectInterruptedDrain);
    const terminals = new Map(exited.map(row => [row.id, row.terminal]));
    const stopped = order.slice(0, exited.length);
    assert.ok(stopped.length > 0 && terminals.size === stopped.length &&
      stopped.every(id => digest(terminals.get(id))) && new Set(terminals.values()).size === stopped.length);
    const finished = stopped.map(id => exited.find(row => row.id === id).finished);
    assert.ok(finished.every((at, index) => at > (index ? finished[index - 1] : written) && at <= observedAt));
    assert.deepEqual(intentIdentity(), identity);
    return { stopped, terminalClaims: stopped.map(id => terminals.get(id)), finished };
  };
  const measured = await snapshot();
  // The host independently verifies the prior decision, stopped processes
  // and SQL ownership for the exited prefix, excluding still-live readers.
  const proof = await owner.readVerifiedInterruptedDrain();
  assert.ok(proof.heartbeat === request.heartbeat && proof.inventorySha256 === inventorySha256 &&
    proof.rollbackInventory === rollbackInventory && proof.recoveryHandoff === handoff.recoveryHandoff &&
    digest(proof.independentReadback) && proof.independentReadback !== predecessor.independentReadback &&
    digest(proof.descendantClosureSha256) && digest(proof.sqlQuietSha256) && proof.unknownCount === 0 &&
    proof.remainingDescendants === 0 && proof.remainingSessions === 0 && proof.preparedTransactions === 0 &&
    Number.isSafeInteger(proof.expiresAt) && proof.expiresAt <= expires);
  assert.deepEqual(proof.stopped, measured.stopped);
  assert.deepEqual(proof.finished, measured.finished);
  assert.deepEqual(proof.terminalClaims, measured.terminalClaims);
  assert.equal(verifyDrainIntent(before, predecessor, handoff, request, proof), pin);
  assert.deepEqual(await recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor), handoff);
  assert.deepEqual(await snapshot(), measured);
  await guard();
  assert.equal(verifyDrainIntent(before, predecessor, handoff, request, proof), pin);
  assert.deepEqual(intentIdentity(), identity);
  const expiresAt = Math.min(proof.expiresAt, handoff.expiresAt, expires);
  assert.ok(expiresAt > Date.now() + 30000);
  // A live original worker is never a restart target. If it exited, it
  // must be recovered and independently requalified before any API.
  const worker = inventory.carriers.find(row => row.service === 'backend');
  assert.equal(order.at(-1), worker.id);
  if (mode === recoveryExecution) return { before, predecessor, handoff, measured, proof, guard, verifyMaintenance,
    expiresAt, identity, intentIdentity, rollbackReleaseSetSha256 };
  return Object.freeze({ heartbeat: request.heartbeat, inventorySha256, rollbackInventory,
    drainIntentSha256: pin, independentReadback: proof.independentReadback, expiresAt,
    worker: measured.stopped.includes(worker.id) ? worker.id : null,
    apis: Object.freeze(measured.stopped.filter(id => id !== worker.id)) });
}

// Start watching only after the new Worker has passed independent review
// and the live census. The issuer must publish after this absence check.
function watchApiRebind(inventory, id, workerSha256) {
  assert.ok(digest(workerSha256) && workerSha256 !== inventory.priorWorker && digest(id));
  const { service, image } = inventory.carriers.find(row => row.id === id);
  const reader = inventory.readers.find(row => row.service === service);
  const slot = bytesDigest(reader.buildId);
  assert.ok(service === 'backend-api-' + slot.slice(0, 48) && image === reader.image);
  const directory = path.join('/var/lib/sabalan-blue-green/api-grants', slot);
  const file = path.join(directory, workerSha256 + '.json');
  const directoryIdentity = () => {
    for (let parent = directory; ; parent = path.dirname(parent)) {
      const current = fs.lstatSync(parent);
      assert.ok(current.isDirectory() && current.uid === 0 && !(current.mode & 0o022));
      if (parent === '/') break;
    }
    const current = fs.lstatSync(directory, { bigint: true });
    assert.ok(current.isDirectory() && current.uid === 0n && !(current.mode & 0o077n));
    return [current.dev, current.ino];
  };
  const root = directoryIdentity();
  assert.ok(!stat(file));
  // Match backend-runtime-owner.py encode(): sorted keys, compact JSON, LF.
  const bytes = Buffer.from(JSON.stringify({ container: id, format: 'sabalan-api-rebind/v1',
    image, service, workerSha256 }) + '\n');
  const digestPin = bytesDigest(bytes);
  let identity, attempted = false;
  const verify = signedPin => {
    assert.equal(signedPin, digestPin);
    assert.deepEqual(directoryIdentity(), root);
    const current = fs.lstatSync(file, { bigint: true });
    assert.ok(current.isFile() && current.uid === 0n && current.nlink === 1n && !(current.mode & 0o077n));
    assert.ok(identity);
    assert.deepEqual([current.dev, current.ino, current.ctimeNs, current.mtimeNs], identity);
    assert.ok(readPinnedContent(file, signedPin, { maximum: 16384 }).equals(bytes));
    const after = fs.lstatSync(file, { bigint: true });
    assert.deepEqual([after.dev, after.ino, after.ctimeNs, after.mtimeNs], identity);
    assert.deepEqual(directoryIdentity(), root);
  };
  const publish = async (decision, check) => {
    assert.ok(!attempted && !identity);
    attempted = true;
    const authorize = async () => {
      await check();
      assertProtectedLock(repository);
      assert.ok(decision.stage === 'before' && decision.carrier.id === id && decision.carrier.status === 'exited' &&
        decision.workerSha256 === workerSha256 && decision.rebindGrantSha256 === digestPin &&
        decision.expiresAt > Date.now() + 30000);
      assert.equal(readerClaim(null, workerSha256, false).active, workerSha256);
      assert.deepEqual(directoryIdentity(), root);
      assert.ok(!stat(file));
    };
    await authorize();
    const dir = fs.openSync(directory, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY);
    try {
      const parent = fs.fstatSync(dir, { bigint: true });
      assert.deepEqual([parent.dev, parent.ino], root);
      // Keep both names relative to the same pinned directory. An interrupted
      // publication remains held by the exclusive recovery intent.
      const base = '/proc/self/fd/' + dir;
      const temporary = path.join(base, '.runtime-' + randomBytes(24).toString('hex'));
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
        await authorize();
        const written = fs.fstatSync(fd, { bigint: true });
        const named = fs.lstatSync(temporary, { bigint: true });
        assert.ok(written.isFile() && written.uid === 0n && written.nlink === 1n &&
          (written.mode & 0o7777n) === 0o600n && written.size === BigInt(bytes.length) &&
          written.dev === named.dev && written.ino === named.ino);
        // link is atomic and refuses even an identical pre-existing target.
        fs.linkSync(temporary, path.join(base, path.basename(file)));
        fs.unlinkSync(temporary);
        fs.fsyncSync(dir);
        const installed = fs.fstatSync(fd, { bigint: true });
        identity = [installed.dev, installed.ino, installed.ctimeNs, installed.mtimeNs];
        await check();
        verify(decision.rebindGrantSha256);
      } finally { fs.closeSync(fd); }
    } finally { fs.closeSync(dir); }
  };
  return Object.freeze({ publish, verify });
}

// No dispatch from main(), install() or the observation callback. A separate
// recovery owner must authenticate the exact intent and each transition.
// A durable intent is never removed or interpreted as permission to resume.
async function recoverInterruptedReaders(owner, request) {
  assert.ok(command === 'installation-drain-recover' && typeof owner.readVerifiedReaderRecoveryStep === 'function' &&
    repository === '/opt/sabalanerp' && sessionPath === path.join(reports, 'active-deployment-session.json') &&
    /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) && valid(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit) &&
    digest(request.approvalSha256) && digest(request.maintenanceSha256) && Object.isFrozen(request));
  const { before, predecessor, handoff, measured, proof, guard, verifyMaintenance, expiresAt,
    identity, intentIdentity, rollbackReleaseSetSha256 } = await interruptedReaderRecovery(owner, request, recoveryExecution);
  const { inventory, inventorySha256, rollbackInventory } = predecessor;
  const worker = inventory.carriers.find(row => row.service === 'backend');
  const remaining = new Set(measured.stopped);
  const apis = measured.stopped.filter(id => id !== worker.id);
  const order = remaining.has(worker.id) ? [worker.id, ...apis] : apis;
  // Only the signed API-first stop and Worker-first return of the reviewed
  // pair can enter the per-step grant writer under this installation lease.
  if (remaining.has(worker.id) && inventory.carriers.length !== 1) {
    assert.ok(inventory.carriers.length === 2 && apis.length === 1 &&
      inventory.carriers.some(row => row.id === apis[0] && row.service.startsWith('backend-api-')) &&
      proof.executorSha256 === handoff.executorSha256 && digest(proof.executorSha256));
    assert.deepEqual(measured.stopped, [apis[0],worker.id]);
  }
  assert.ok(order.length && order.length === remaining.size && order.every(digest));
  const file = path.join(reports, 'biometric-reader-recovery-' + deploymentId + '.json');
  const bytes = Buffer.from(JSON.stringify({ format: 'sabalan-biometric-reader-recovery-intent/v1',
    deploymentId, releaseId, targetCommit, heartbeat: request.heartbeat, maintenanceSha256: request.maintenanceSha256,
    inventorySha256, rollbackInventory, drainIntentSha256: proof.drainIntentSha256,
    recoveryReadySha256: handoff.recoveryReadySha256, recoveryHandoff: handoff.recoveryHandoff,
    independentReadback: proof.independentReadback, order }) + '\n');
  const pin = bytesDigest(bytes);
  const expected = structuredClone(inventory);
  const { closedPredecessor, waitForClosedApi } = await import('./erp-api-carrier.mjs');
  const terminals = new Map();
  for (const id of apis) {
    const prior = inventory.carriers.find(c => c.id === id);
    if (!closedPredecessor(prior)) continue;
    const reader = inventory.readers.find(r => r.service === prior.service);
    const raw = readPinnedContent(path.join(coordination, 'erp-api', bytesDigest(reader.buildId),
      'deployment-runtime-native.json'), undefined, { maximum: 16384 });
    const claim = JSON.parse(raw);
    assert.ok(nativeClaimBytes(claim).equals(raw) && claim.phase === 'QUIESCENT' &&
      claim.activeClaimSha256 === prior.activeClaimSha256 && hash(claim) === measured.terminalClaims[measured.stopped.indexOf(id)]);
    terminals.set(id, bytesDigest(raw));
  }
  const rebindChecks = new Map();
  const admittedGrants = new Map();
  let fence;
  const fenceIdentity = () => {
    const { dev, ino, ctimeNs } = fs.lstatSync(file, { bigint: true });
    return { dev, ino, ctimeNs };
  };
  const check = async () => {
    await guard();
    assert.ok(expiresAt > Date.now() + 30000);
    assert.deepEqual(intentIdentity(), identity);
    assert.equal(verifyDrainIntent(before, predecessor, handoff, request, proof), proof.drainIntentSha256);
    if (!fence) assert.ok(!stat(file));
    else {
      assert.ok(readPinnedContent(file, pin, { privatePlan: true, maximum: 65536 }).equals(bytes));
      assert.deepEqual(fenceIdentity(), fence);
    }
  };
  const census = async () => {
    verifyMaintenance();
    await check();
    const exited = await readerInventory(request, rollbackReleaseSetSha256, check, expected, remaining, inventory.priorWorker,
      { inventory, inventorySha256, recoveryIntentSha256: pin, terminals });
    assert.equal(exited.length, remaining.size);
    for (const { id, terminal, finished } of exited) {
      const index = measured.stopped.indexOf(id);
      assert.ok(index >= 0 && terminal === measured.terminalClaims[index] && finished === measured.finished[index]);
    }
    await check();
  };
  const seen = new Set([proof.independentReadback, proof.admission, predecessor.independentReadback]);
  let previousReadback = proof.independentReadback;
  const review = async (stage, index) => {
    await check();
    const decision = Object.freeze(structuredClone(await owner.readVerifiedReaderRecoveryStep()));
    const { independentReadback, carrier } = decision;
    assert.ok(decision.recoveryIntentSha256 === pin && decision.heartbeat === request.heartbeat &&
      decision.stage === stage && decision.index === index && decision.previousReadback === previousReadback &&
      digest(independentReadback) && !seen.has(independentReadback) && decision.unknownCount === 0 &&
      Number.isSafeInteger(decision.expiresAt) && decision.expiresAt <= expiresAt);
    seen.add(independentReadback);
    previousReadback = independentReadback;
    if (stage === 'after') {
      const prior = expected.carriers.find(row => row.id === order[index]);
      const { activeClaimSha256, instanceSha256, lifetimeSha256 } = carrier;
      assert.ok([activeClaimSha256, instanceSha256, lifetimeSha256].every(digest) &&
        activeClaimSha256 !== prior.activeClaimSha256 && instanceSha256 !== prior.instanceSha256 &&
        lifetimeSha256 !== prior.lifetimeSha256 && remaining.delete(prior.id));
      // Only runtime identity can change. IDs, images, mounts and all
      // previously healthy siblings remain bound to the exact original cut.
      Object.assign(prior, { activeClaimSha256, instanceSha256, lifetimeSha256 });
      if (prior.service === 'backend') expected.priorWorker = activeClaimSha256;
      else if (prior.health === 'maintenance-closed') {
        assert.ok(closedPredecessor(prior) && carrier.health === prior.health);
      }
    }
    assert.equal(decision.workerSha256, expected.priorWorker);
    assert.deepEqual(decision.remaining, [...remaining]);
    if (stage === 'intent') assert.equal(carrier, null);
    else if (stage === 'before') {
      const id = order[index], position = measured.stopped.indexOf(id);
      assert.ok(position >= 0 && remaining.has(id));
      assert.deepEqual(carrier, { id, status: 'exited', terminal: measured.terminalClaims[position],
        finished: measured.finished[position] });
    } else assert.deepEqual(carrier, expected.carriers.find(row => row.id === order[index]));
    assert.deepEqual(await recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor), handoff);
    await census();
    if (expected.priorWorker !== inventory.priorWorker) {
      assert.equal(readerClaim(null, expected.priorWorker, false).active, expected.priorWorker);
      const id = order[index];
      if (stage === 'after' && id === worker.id) {
        for (const api of apis) rebindChecks.set(api, watchApiRebind(inventory, api, expected.priorWorker));
      } else if (stage === 'before') {
        assert.ok(id !== worker.id && rebindChecks.has(id) && !admittedGrants.has(id) &&
          digest(decision.rebindGrantSha256));
        await rebindChecks.get(id).publish(decision, async () => {
          // Revalidate the live fleet before writing, before linking, and
          // after directory sync, under this API's independent before step.
          await census();
          assert.ok(fence && remaining.has(id) && !remaining.has(worker.id) &&
            decision.workerSha256 === expected.priorWorker && decision.expiresAt > Date.now() + 30000 &&
            decision.index === index && decision.recoveryIntentSha256 === pin &&
            decision.independentReadback === previousReadback && admissionUntil > Date.now() + 30000);
          for (const [api, grant] of admittedGrants) rebindChecks.get(api).verify(grant);
        });
        admittedGrants.set(id, decision.rebindGrantSha256);
      }
      // api_grant reads its read-only bind without consuming the file.
      // Pin the exact grant through the API start and all later reviews.
      for (const [api, grant] of admittedGrants) rebindChecks.get(api).verify(grant);
    }
    assert.ok(decision.expiresAt > Date.now() + 30000);
    return decision.expiresAt;
  };
  // Docker acknowledges start before the health check and native claim
  // are ready. Observe only this incarnation. A restart, lost admission or
  // timeout leaves the durable intent held and never issues a second start.
  const waitForReader = async (id, until) => {
    const prior = inventory.carriers.find(row => row.id === id);
    const finished = measured.finished[measured.stopped.indexOf(id)];
    const fields = '[{{json .Id}},{{json .Image}},{{json .State.Status}},{{json .State.Pid}},' +
      '{{json .State.StartedAt}},{{json .RestartCount}},{{json .State.Health.Status}},' +
      '{{json .State.Running}},{{json .State.Dead}},{{json .State.Paused}},' +
      '{{json .State.Restarting}},{{json .State.OOMKilled}},{{json .State.Error}}]';
    let instance;
    for (;;) {
      await check();
      verifyMaintenance();
      for (const [api, grant] of admittedGrants) rebindChecks.get(api).verify(grant);
      const left = until - Date.now() - 30000;
      assert.ok(Number.isSafeInteger(left) && left > 0);
      const raw = execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
        'inspect', '--type=container', '--format', fields, id], {
        encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'],
        timeout: Math.min(10000, left), maxBuffer: 4096,
      });
      const [actual,image,status,pid,start,count,health,running,dead,paused,restarting,oom,error] = JSON.parse(raw);
      assert.ok(actual === id && image === prior.image && status === 'running' && running === true &&
        [dead,paused,restarting,oom].every(value => value === false) && error === '' &&
        Number.isSafeInteger(pid) && pid > 1 && count === 0 && Date.parse(start) > finished &&
        (terminals.has(id) ? ['starting','unhealthy'] : ['starting','healthy']).includes(health));
      instance ??= hash([pid,start,count]);
      assert.equal(instance, hash([pid,start,count]));
      await check();
      assert.ok(until > Date.now() + 30000);
      if (terminals.has(id) ? waitForClosedApi(id, until - Date.now() - 30000) : health === 'healthy') {
        await check();
        assert.ok(until > Date.now() + 30000);
        return instance;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  };
  await census();
  const admissionUntil = await review('intent', -1);
  const fd = fs.openSync(file, 'wx', 0o400);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const directory = fs.openSync(reports, fs.constants.O_DIRECTORY | fs.constants.O_RDONLY);
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  fence = fenceIdentity();
  for (const [index, id] of order.entries()) {
    assert.ok(remaining.has(id) && (id === worker.id ? index === 0 : !remaining.has(worker.id)));
    const deadline = await review('before', index);
    const timeout = Math.min(admissionUntil, deadline) - Date.now() - 30000;
    assert.ok(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2147483647);
    // Start the verified exited ID once. Never restart, recreate or retry.
    const reply = execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock', 'start', id],
      { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 4096 });
    assert.equal(reply.trim(), id);
    const instance = await waitForReader(id, Math.min(admissionUntil, deadline, expiresAt));
    await review('after', index);
    assert.equal(expected.carriers.find(row => row.id === id).instanceSha256, instance);
  }
  assert.ok(remaining.size === 0 && admissionUntil > Date.now() + 30000);
  await check();
}

// Deliberately not a CLI entry. The check command is observation-only.
// An independently admitted executor must enter this branch under a fresh
// installation-drain decision. A separate heartbeat and owner verify closure.
async function orderedReaderDrain({ owner, request, before, predecessor, proof, handoff, expires, guard }) {
  assert.ok(command === 'installation-drain' && phase === 'TRAFFIC_BLOCKED' &&
    request.heartbeat === before.previousHash && proof.heartbeat === request.heartbeat);
  const { inventory } = predecessor;
  const { carriers, rollbackReleaseSetSha256 } = inventory;
  const worker = carriers.find(row => row.service === 'backend');
  const apis = carriers.filter(row => row.service.startsWith('backend-api-'));
  assert.ok(worker && apis.length + 1 === carriers.length && carriers.every(row => digest(row.id)) &&
    new Set(carriers.map(row => row.id)).size === carriers.length && worker.activeClaimSha256 === inventory.priorWorker);
  const order = [...apis, worker];
  const stopped = new Set();
  const verifyMaintenance = maintenanceGuard(before, expires);
  const deadline = Math.min(expires, handoff.expiresAt, proof.expiresAt) - 30000;
  const check = async () => {
    await guard();
    assert.ok(Date.now() < deadline && !stat(pointer) && !stat(registryRoot));
  };
  const recheckRecovery = async () => {
    assert.ok(!predecessor.closure && !handoff.closureSha256 && digest(proof.recoveryReadySha256) &&
      proof.inventorySha256 === predecessor.inventorySha256 && proof.rollbackInventory === predecessor.rollbackInventory &&
      proof.recoveryHandoff === handoff.recoveryHandoff &&
      proof.recoveryReadySha256 === handoff.recoveryReadySha256 && proof.unknownCount === 0);
    assert.deepEqual(await recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor), handoff);
    await check();
  };
  const observe = async () => {
    verifyMaintenance();
    const claims = await readerInventory(request, rollbackReleaseSetSha256, check, inventory, stopped);
    assert.equal(claims.filter(digest).length, stopped.size);
    return claims;
  };

  // An exclusive, durable intent fences a second attempt even when Docker
  // loses a reply. Never turn partial completion into an automatic retry.
  await observe();
  const file = drainIntentPath();
  await recheckRecovery();
  const intent = admittedDrainIntent(predecessor, handoff, request, proof);
  const pin = proof.drainIntentSha256;
  const fd = fs.openSync(file, 'wx', 0o400);
  try { fs.writeFileSync(fd, intent); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const directory = fs.openSync(reports, fs.constants.O_DIRECTORY | fs.constants.O_RDONLY);
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  const assertIntent = () => {
    const raw = readPinnedContent(file, pin, { privatePlan: true, maximum: 65536 });
    assert.equal(bytesDigest(raw), proof.drainIntentSha256);
    assert.ok(raw.equals(admittedDrainIntent(predecessor, handoff, request, proof)));
    assert.deepEqual(JSON.parse(raw).order, order.map(row => row.id));
  };
  for (const row of order) {
    await observe();
    if (row === worker) assert.ok(apis.every(api => stopped.has(api.id)));
    await recheckRecovery();
    assertIntent();
    const timeout = deadline - Date.now();
    assert.ok(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2147483647);
    // As in protected API retirement, never escalate to a daemon-side kill.
    // The client deadline only ends observation and leaves the intent held.
    const reply = execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
      'stop', '--timeout', '-1', row.id], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 4096 });
    assert.equal(reply.trim(), row.id);
    stopped.add(row.id);
    await check();
    assertIntent();
    await observe();
  }
  assert.equal(stopped.size, carriers.length);
  // No journal completion here. Only installation-drained can certify the
  // independent readback, SQL quiet and descendant closure for this census.
}

// A staged standalone Worker must never be treated as an ACTIVE runtime.
// Check the scoped view in place so the owner can verify the original row.
function verifyCreatedWorker(row, inventory, registry, base, registryTarget, verifyBiometricFleet) {
  const { Config: config, State: state, HostConfig: host, NetworkSettings: net, Mounts: mounts } = row;
  const labels = config.Labels;
  const prior = inventory.carriers.find(item => item.service === 'backend');
  assert.ok(prior.status === 'running' && prior.health === 'healthy' && prior.id !== row.Id &&
    prior.image === inventory.previousBackend && prior.activeClaimSha256 === inventory.priorWorker &&
    row.Image === enrollmentWorker(inventory).image && row.Name === '/sabalanerp-backend-1' &&
    labels['com.docker.compose.project'] === 'sabalanerp' && labels['com.docker.compose.service'] === 'backend' &&
    labels['com.docker.compose.oneoff'] === 'False' && labels['io.sabalan.performance.source-commit'] === enrollmentWorker(inventory).commit &&
    !Object.hasOwn(labels, 'io.sabalan.browser.build-id'));
  assert.ok(state.Status === 'created' && state.Pid === 0 && state.Running === false && state.Paused === false &&
    state.Restarting === false && state.Dead === false && state.OOMKilled === false && state.ExitCode === 0 &&
    state.Error === '' && state.StartedAt === '0001-01-01T00:00:00Z' && state.FinishedAt === state.StartedAt &&
    row.RestartCount === 0 && host.RestartPolicy.Name === 'no' && host.RestartPolicy.MaximumRetryCount === 0 &&
    host.AutoRemove === false && host.Privileged === false && !host.PidMode && !host.Init &&
    host.PublishAllPorts === false && ['none', 'sabalanerp_app_network'].includes(host.NetworkMode) &&
    Object.keys(net.Networks).every(name => name === host.NetworkMode));
  for (const ports of [host.PortBindings, net.Ports]) if (ports !== null) assert.deepEqual(ports, {});
  assert.deepEqual(config.Cmd, ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']);
  if (config.Entrypoint !== null) assert.deepEqual(config.Entrypoint, ['docker-entrypoint.sh']);
  const names = config.Env.map(line => line.split('=', 1)[0]);
  assert.ok(new Set(names).size === names.length && !names.some(name =>
    name.startsWith('DEPLOYMENT_SMS_') || name.startsWith('ERP_API_') ||
    ['SABALAN_DIRECT_TARGET', 'DEPLOYMENT_ACCOUNTING_GRANT_SHA256', 'DEPLOYMENT_LEASE_TOKEN'].includes(name)) &&
    (!names.includes('BACKEND_RUNTIME_ROLE') || config.Env.includes('BACKEND_RUNTIME_ROLE=standalone')) &&
    config.Env.includes('APP_COMMIT=' + enrollmentWorker(inventory).commit) && config.Env.includes('SABALAN_DATABASE_TRANSPORT=native-postgres-v1'));
  const protectedPaths = ['/run/sabalan-native-sms.json', '/run/sabalan-native-sms-drain.json',
    '/run/sabalan-buyer-sms-hold.json', '/run/sabalan-sms-installation.json', '/run/sabalan-native-accounting.json'];
  const safe = value => typeof value === 'string' && path.posix.isAbsolute(value) && value !== '/' &&
    path.posix.resolve(value) === value && protectedPaths.every(file =>
      value !== file && !file.startsWith(value + '/') && !value.startsWith(file + '/'));
  assert.ok(Object.keys(config.Volumes ?? {}).every(safe) && mounts.every(m =>
    safe(m.Destination) && (m.Type === 'bind' || m.Type === 'volume') && safe(m.Source)) &&
    new Set(mounts.map(m => m.Destination)).size === mounts.length);
  verifyBiometricFleet(registry, base, [row.Id], [row]);
  const preserved = mounts.filter(m => m.Destination !== registryTarget);
  assert.ok(preserved.length === mounts.length - 1 && preserved.every(m => typeof m.Mode === 'string') &&
    readerMountsSha256(preserved) === prior.mountsSha256);
  const volume = preserved.find(m => m.Destination === '/app/recovery-coordination');
  const socket = preserved.find(m => m.Destination === '/run/sabalan-postgres');
  assert.ok(volume?.Type === 'volume' && volume.Name === 'sabalanerp_recovery_coordination' &&
    volume.Source === coordination && volume.RW === true && socket?.Type === 'bind' &&
    socket.Source === socket.Destination && socket.RW === false && socket.Propagation === 'rprivate');
}

// The installation owner keeps the reviewed Docker census and parsed registry
// base inside its live gate. Never accept these from the CLI or carrier env.
async function verifyStagedReaders(owner, request, predecessor, handoff, cut, guard, plan) {
  const { inventory, closure } = predecessor;
  const { priorWorker, carriers, readers, previousBackend } = inventory;
  const { BrowserRoutingStore } = await import('./browser-routing-store.mjs');
  const { compileBrowserApiBindings, erpApiService } = await import('./browser-release-routing.mjs');
  const { verifyCreatedErpApiCarrier } = await import('./erp-api-carrier.mjs');
  const { registryTarget, verifyBiometricFleet } = await import('./biometric-registry-binding.mjs');
  const routing = new BrowserRoutingStore({ directory: path.join(repository, '.deploy-state/erp-blue-green/publications') });
  let entered = false, verified = false;
  await owner.withVerifiedStagedFleet(async ({ proof, rows, registry, base }) => {
    assert.ok(!entered && command === 'installation-stage' && phase === 'MUTATION_STARTED');
    entered = true;
    await guard();
    const { stagedFleetSha256, expiresAt } = proof;
    const requestSha256 = hash(Object.keys(request).sort().map(key => [key, request[key]]));
    assert.ok(plan.installationRequestSha256 === requestSha256 && plan.installation === cut.hash &&
      plan.inventorySha256 === hash(inventory) && plan.rollbackReleaseSetSha256 === inventory.rollbackReleaseSetSha256 &&
      plan.maintenanceSha256 === request.maintenanceSha256 && plan.recoveryHandoff === proof.recoveryHandoff &&
      plan.legacyCheckpoint === proof.legacyCheckpoint && plan.independentReadback === proof.independentReadback &&
      plan.rollbackInventory === proof.rollbackInventory &&
      plan.closureSha256 === hash(closure) && plan.recoveryReadySha256 === handoff.recoveryReadySha256 &&
      plan.readers.length === rows.length);
    assert.ok(proof.binding.installationRequestSha256 === requestSha256 &&
      proof.binding.installation === cut.hash && proof.binding.heartbeat === request.heartbeat &&
      proof.recoveryReadySha256 === handoff.recoveryReadySha256 &&
      digest(stagedFleetSha256) && proof.independentAdmission === request.approvalSha256 &&
      proof.rollbackReleaseSetSha256 === inventory.rollbackReleaseSetSha256 &&
      proof.recoveryHandoff === handoff.recoveryHandoff && proof.closureSha256 === hash(closure) &&
      proof.legacyCheckpoint === cut.details.legacyCheckpoint && proof.rollbackInventory === predecessor.rollbackInventory &&
      proof.independentReadback === cut.details.independentReadback && Number.isSafeInteger(expiresAt) &&
      expiresAt <= handoff.expiresAt && expiresAt > Date.now() + 30000);
    const head = await routing.readPublication();
    const history = await routing.readErpFrontendHistory();
    assert.ok(head.publicationSha256 === inventory.publicationSha256 && head.rollbackBuildId === inventory.rollbackBuildId);
    const { builds, apiBindings } = head.registry;
    const owners = compileBrowserApiBindings(Object.fromEntries(builds.map(build => [build.id, build])), apiBindings);
    const apis = new Map();
    assert.deepEqual(Object.values(owners).map(binding => {
      const service = erpApiService(binding);
      if (service === 'backend') assert.equal(binding.image, previousBackend);
      else {
        assert.ok(!apis.has(service));
        apis.set(service, binding);
      }
      return { service, buildId: binding.buildId, image: binding.image };
    }), readers);
    const remaining = new Set(carriers.map(row => row.service));
    const ids = new Set(carriers.map(row => row.id));
    assert.ok(Array.isArray(rows) && rows.length === carriers.length && rows.length === apis.size + 1);
    const identities = rows.map(row => {
      const service = row.Config.Labels['com.docker.compose.service'];
      const binding = apis.get(service);
      const definition = plan.readers.find(item => item.service === service);
      const { prior, staged } = definition;
      const preserved = row.Mounts.filter(m => m.Destination !== staged.registry.target);
      const added = row.Mounts.filter(m => m.Destination === staged.registry.target);
      assert.ok(definition.name === row.Name && definition.buildId === (binding?.buildId ?? null) &&
        row.Id !== prior.id && row.Image === staged.image && row.State.Status === staged.status &&
        row.HostConfig.NetworkMode === definition.network && row.HostConfig.RestartPolicy.Name === staged.restart &&
        hash(row.Config.Cmd) === hash(definition.cmd) && hash(row.Config.Entrypoint) === hash(definition.entrypoint) &&
        readerMountsSha256(preserved) === prior.mountsSha256 && readerMountsSha256(prior.mounts) === prior.mountsSha256 &&
        added.length === 1 && added[0].Type === staged.registry.type && added[0].Source === staged.registry.source &&
        added[0].RW === false && added[0].Propagation === staged.registry.bind.propagation);
      assert.ok(remaining.delete(service) && digest(row.Id) && !ids.has(row.Id) &&
        row.Image === (service === 'backend' ? previousBackend : binding.image));
      ids.add(row.Id);
      return [row.Id, service, row.Image, binding?.buildId ?? null];
    });
    assert.ok(!remaining.size && rows.some(row => row.Image === previousBackend));
    assert.equal(hash([...identities].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), stagedFleetSha256);
    const workerIndex = identities.findIndex(item => item[1] === 'backend');
    verifyCreatedWorker(rows[workerIndex], inventory, registry, base, registryTarget, verifyBiometricFleet);
    const worker = readerClaim(null, priorWorker, true);
    assert.equal(worker.terminal, closure.terminalClaims[0]);
    assert.equal(worker.terminal, plan.readers.find(item => item.service === 'backend').prior.terminalClaimSha256);
    assert.equal(closure.terminalClaims.length, apis.size + 1);
    let index = 1;
    for (const [service, binding] of apis) {
      let edgeAddress;
      const claim = readerClaim(binding.buildId, priorWorker, true, terminal => {
        edgeAddress = terminal.edgeAddress;
      });
      assert.equal(claim.terminal, closure.terminalClaims[index++]);
      assert.equal(claim.terminal, plan.readers.find(item => item.service === service).prior.terminalClaimSha256);
      assert.equal(claim.active, carriers.find(item => item.service === service).activeClaimSha256);
      const position = identities.findIndex(item => item[1] === service);
      assert.deepEqual(verifyCreatedErpApiCarrier({ row: rows[position], binding, priorWorker, edgeAddress,
        registry, base, identities, stagedFleetSha256 }), identities[position]);
    }
    assert.deepEqual(await routing.readPublication(), head);
    assert.deepEqual(await routing.readErpFrontendHistory(), history);
    await guard();
    assert.ok(!stat(pointer) && stat(registryRoot)?.isDirectory() && !fs.readdirSync(registryRoot).length &&
      expiresAt > Date.now() + 30000);
    verified = true;
  });
  assert.ok(entered && verified);
}

// This separate authority must verify the signed pre-staging decision, the
// independently restored legacy cut and the recovery handoff. The host's
// 'installation' review binds already staged container IDs and cannot do this.
// Fixed locations only. Do not forward messages, claims or process arguments.
let closureLocation = 'OPEN';
async function install() {
  const [approvalSha256, maintenanceSha256, ...extra] = process.argv.slice(9);
  assert.ok((command === 'installation-preflight' ? extra.length === 1 && path.isAbsolute(extra[0]) : !extra.length) &&
    digest(approvalSha256) && digest(maintenanceSha256) &&
    repository === '/opt/sabalanerp' && sessionPath === path.join(reports, 'active-deployment-session.json'));
  assertProtectedLock(repository);
  const { withVerifiedBiometricInstallation, initializeBiometricMaintenance } =
    await import('./biometric-registry-controller.mjs');
  if (typeof withVerifiedBiometricInstallation !== 'function' || typeof initializeBiometricMaintenance !== 'function')
    throw new Error('BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE');
  const binding = { repository, sessionPath, phase, command, approvalSha256, maintenanceSha256 };
  const preflight = command === 'installation-preflight';
  const capturing = command === 'installation-inventory';
  const executing = command === 'installation-drain';
  const checking = command === 'installation-drain-check' || executing;
  const drained = command === 'installation-drained';
  const trafficBlocked = capturing || checking || drained;
  const preparing = command === 'installation-prepare';
  const staging = command === 'installation-stage';
  assert.ok(preflight || trafficBlocked || preparing || staging || command === 'installation-initialize');
  assert.equal(phase, preflight ? 'PREFLIGHT' : trafficBlocked ? 'TRAFFIC_BLOCKED' : preparing ? 'REMOTE_CHECKPOINT_VERIFIED' : 'MUTATION_STARTED');
  assert.ok(!stat(pointer) && !stat(path.join(reports, 'biometric-registry.prepared.json')));
  assert.equal(Boolean(stat(registryRoot)), !preflight && !trafficBlocked && !preparing && !staging);
  if (preflight) assert.ok(!stat(sessionPath));
  else assert.ok(valid(deploymentId) && valid(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
  if (drained) closureLocation = 'SESSION';
  const { before, cut, expires, rollbackReleaseSetSha256 } = preflight ? {} : trafficBlocked ? beforeReaderDrain(capturing) : installationCut(preparing);
  const identity = { repository, sessionPath, deploymentId, releaseId, targetCommit, phase };
  const request = Object.freeze(preflight ? binding : { ...binding, ...identity,
    heartbeat: before.previousHash, installation: cut?.hash ?? null });
  const predecessor = preflight || capturing ? null : recordedReaderInventory(before, request, rollbackReleaseSetSha256);
  if (cut) assert.equal(predecessor.rollbackInventory, cut.details.rollbackInventory);
  let entered = false, done = false;
  if (drained) closureLocation = 'ISSUER';
  await withVerifiedBiometricInstallation(request, async owner => {
    assert.ok(!entered);
    entered = true;
    let handoff;
    const guard = async () => {
      assert.equal(await owner.assertOwnership(), true);
      if (handoff) assert.ok(handoff.expiresAt > Date.now() + 30000);
      assertProtectedLock(repository);
      if (!preflight) {
        assert.deepEqual(observeSession(), before);
        assert.equal(rollbackBinding(before.rows[0].details), rollbackReleaseSetSha256);
        assert.ok(expires > Date.now() + 30000);
      }
    };
    await guard();
    if (drained) closureLocation = 'HANDOFF';
    handoff = await recoveryHandoff(owner, request, rollbackReleaseSetSha256, predecessor);
    await guard();
    if (predecessor?.closure) {
      assert.equal(handoff.closureSha256, hash(predecessor.closure));
      verifyDrainIntent(before, predecessor, handoff, request);
    }
    let stagingPlan;
    if (preparing || staging) {
      // Rebind the current Docker census and the native files to the same
      // closure after checkpoint work and immediately before replacement.
      const { inventory, closure } = predecessor;
      const observed = await readerInventory(request, rollbackReleaseSetSha256, guard, inventory, true);
      assert.deepEqual(staging ? observed.terminalClaims : observed, closure.terminalClaims);
      if (staging) stagingPlan = Object.freeze({
        installationRequestSha256: hash(Object.keys(request).sort().map(key => [key, request[key]])),
        installation: cut.hash, inventorySha256: predecessor.inventorySha256, closureSha256: hash(closure),
        maintenanceSha256: request.maintenanceSha256, rollbackReleaseSetSha256, recoveryHandoff: handoff.recoveryHandoff,
        legacyCheckpoint: cut.details.legacyCheckpoint, rollbackInventory: predecessor.rollbackInventory,
        independentReadback: cut.details.independentReadback, recoveryReadySha256: handoff.recoveryReadySha256,
        readers: observed.definitions,
      });
    }
    if (preflight) {
      assert.ok(!stat(sessionPath) && !stat(pointer) && !stat(registryRoot));
    } else if (capturing) {
      const inventory = await readerInventory(request, rollbackReleaseSetSha256, guard);
      const inventorySha256 = hash(inventory);
      // The independent observer must measure the fleet itself. Pass no
      // receipt, environment or inventory for the owner to sign on our behalf.
      const proof = await owner.readVerifiedReaderInventory();
      const { rollbackInventory, independentReadback, expiresAt } = proof;
      assert.ok(proof.inventorySha256 === inventorySha256 && digest(rollbackInventory) && digest(independentReadback) &&
        Number.isSafeInteger(expiresAt) && expiresAt <= expires);
      assert.deepEqual(await readerInventory(request, rollbackReleaseSetSha256, guard), inventory);
      await guard();
      assert.ok(!stat(pointer) && !stat(registryRoot) && expiresAt > Date.now() + 30000);
      append(before, { inventory, inventorySha256, rollbackInventory, independentReadback },
        inventoryEvent, Math.min(expiresAt, handoff.expiresAt));
    } else if (checking || drained) {
      const { inventory, inventorySha256, rollbackInventory } = predecessor;
      const snapshot = () => readerInventory(request, rollbackReleaseSetSha256, guard, inventory, drained);
      if (drained) closureLocation = 'CENSUS';
      const measured = await snapshot();
      if (checking) {
        assert.deepEqual(measured, inventory);
        const plan = JSON.parse(readPinnedContent(path.join(repository, '.deploy-state',
          'legacy-backend-drain-' + deploymentId + '.json'), undefined, { privatePlan: true, maximum: 1024 ** 2 }));
        const backend = inventory.carriers.find(row => row.service === 'backend');
        assert.ok(plan.format === 'sabalan-legacy-backend-signal/v2' && plan.deploymentId === deploymentId &&
          plan.signalDelivered === false && plan.productionMutation === false &&
          plan.releaseId === releaseId && plan.snapshot.container.kind === 'NATIVE_WRAPPER_NOT_REQUIRED' &&
          plan.snapshot.container.containerId === backend.id && plan.snapshot.container.image === backend.image);
      }
      if (drained) closureLocation = 'INTENT';
      const intentPin = drained ? verifyDrainIntent(before, predecessor, handoff, request) : null;
      if (checking) assert.ok(!stat(drainIntentPath()));
      if (drained) closureLocation = 'DECISION';
      const proof = checking ? await owner.readVerifiedDrainAdmission() : await owner.readVerifiedReaderClosure();
      if (drained) closureLocation = 'RECHECK';
      assert.ok(proof.inventorySha256 === inventorySha256 && proof.rollbackInventory === rollbackInventory &&
        proof.heartbeat === request.heartbeat && proof.recoveryHandoff === handoff.recoveryHandoff &&
        proof.recoveryReadySha256 === handoff.recoveryReadySha256 && proof.independentReadback !== predecessor.independentReadback &&
        digest(proof.independentReadback) && Number.isSafeInteger(proof.expiresAt) && proof.expiresAt <= expires);
      assert.deepEqual(await snapshot(), measured);
      await guard();
      assert.ok(proof.expiresAt > Date.now() + 30000);
      if (checking) {
        assert.ok(proof.unknownCount === 0 && digest(proof.executorSha256) && digest(proof.recoveryReadySha256));
        if (executing) {
          admittedDrainIntent(predecessor, handoff, request, proof);
          await orderedReaderDrain({ owner, request, before, predecessor, proof, handoff, expires, guard });
        } else {
          assert.ok(!Object.hasOwn(proof, 'drainIntentSha256'));
        }
      } else {
        assert.equal(verifyDrainIntent(before, predecessor, handoff, request, proof), intentPin);
        const { terminalClaims, descendantClosureSha256, sqlQuietSha256, independentReadback } = proof;
        assert.deepEqual(terminalClaims, measured);
        assert.ok(new Set(measured).size === inventory.carriers.length && digest(descendantClosureSha256) && digest(sqlQuietSha256) &&
          proof.remainingDescendants === 0 && proof.remainingSessions === 0 && proof.preparedTransactions === 0);
        if (drained) closureLocation = 'APPEND';
        append(before, { heartbeat: request.heartbeat, inventorySha256, rollbackInventory, terminalClaims, descendantClosureSha256,
          sqlQuietSha256, independentReadback }, drainEvent, Math.min(proof.expiresAt, handoff.expiresAt));
      }
    } else if (preparing) {
      const proof = await owner.readVerifiedInstallationPreparation();
      assert.equal(proof.rollbackInventory, predecessor.rollbackInventory);
      const { legacyCheckpoint, rollbackInventory, independentReadback, expiresAt } = proof;
      assert.ok([legacyCheckpoint, rollbackInventory, independentReadback].every(digest) &&
        Number.isSafeInteger(expiresAt));
      await guard();
      assert.ok(!stat(pointer) && !stat(registryRoot));
      append(before, { format: 'sabalan-biometric-installation/v1', releaseId, targetCommit,
        legacyCheckpoint, rollbackInventory, independentReadback }, installationPrepared, Math.min(expiresAt, expires, handoff.expiresAt));
    } else if (staging) {
      // The authorized stager owns the entire fleet, including retained and
      // rollback readers. It must leave the registry and recovery roots empty.
      assert.equal(typeof owner.withVerifiedStagedFleet, 'function');
      await guard();
      assert.equal(await owner.stageApprovedCarriers(stagingPlan), true);
      await guard();
      await verifyStagedReaders(owner, request, predecessor, handoff, cut, guard, stagingPlan);
      await guard();
      assert.ok(!stat(pointer) && stat(registryRoot)?.isDirectory() && !fs.readdirSync(registryRoot).length);
    } else {
      const result = await initializeBiometricMaintenance(Object.freeze({ ...identity,
        action: 'initialize', command: 'initialize' }));
      await guard();
      const { operationId, generation, recoveryReference, journalAnchor } = result;
      assert.ok(digest(operationId) && generation === 1 && digest(journalAnchor) && digest(recoveryReference) &&
        result.reference === recoveryReference && recoveryReference !== cut.details.legacyCheckpoint);
      const completed = Object.freeze({ installation: cut.hash, operationId, generation, recoveryReference, journalAnchor });
      const proof = await owner.readVerifiedInstallationCompletion(completed);
      assert.deepEqual(proof.completed, completed);
      assert.equal(proof.independentAdmission, approvalSha256);
      assert.equal(proof.recoveryHandoff, handoff.recoveryHandoff);
      assert.equal(proof.closureSha256, handoff.closureSha256);
      assert.equal(proof.recoveryReadySha256, handoff.recoveryReadySha256);
      assert.ok(digest(proof.independentReadback) && Number.isSafeInteger(proof.expiresAt));
      const { configurationState } = await import('./biometric-registry-state.mjs');
      const readPointer = configurationState(reports).inspectGenerationOne;
      await guard();
      const sealed = readPointer();
      assert.equal(sealed?.pending, null);
      assert.deepEqual(sealed.value, { generation, recoveryReference });
      assert.deepEqual(enrollment(), sealed.value);
      assert.ok(digest(proof.operationId) && proof.operationId !== operationId);
      const details = { format: 'sabalan-biometric-installation-completed/v1', releaseId, targetCommit,
        ...completed, independentReadback: proof.independentReadback };
      const deadline = Math.min(proof.expiresAt, expires, handoff.expiresAt);
      append(before, details, 'biometric-installation-completed', deadline);
      // The former guard pins the pre-append tail. Compare exactly one new
      // row instead, without a new heartbeat, request or second append.
      return readback => {
        assert.ok(!done && Object.isFrozen(readback));
        const after = observeSession();
        assert.ok(after.dev === before.dev && after.ino === before.ino && after.size > before.size &&
          after.rows.length === before.rows.length + 1);
        assert.deepEqual(after.rows.slice(0, -1), before.rows);
        const row = after.rows.at(-1);
        assertInstallationAppend(after.rows, row, before.rows.filter(r => r.event === 'phase-transition').at(-1));
        assert.equal(row.event, 'biometric-installation-completed');
        assert.deepEqual(row.details, details);
        assert.deepEqual(readback, { legacyCheckpoint: cut.details.legacyCheckpoint, generation, recoveryReference,
          completionHash: row.hash, completionOperationId: proof.operationId });
        assert.equal(rollbackBinding(after.rows[0].details), rollbackReleaseSetSha256);
        assert.deepEqual(readPointer(), sealed);
        assert.deepEqual(enrollment(), sealed.value);
        assert.ok(deadline > Date.now() + 30000);
        done = true;
      };
    }
    done = true;
  });
  if (drained) closureLocation = 'RETURN';
  assert.ok(done);
}

// Keep diagnostic and recovery ownership separate. A check can never
// consume a step decision or start a reader.
async function interruptedDrainCommand(mode) {
  const recover = mode === recoveryExecution;
  const [approvalSha256, maintenanceSha256, ...extra] = process.argv.slice(9);
  assert.ok(command === (recover ? 'installation-drain-recover' : 'installation-drain-recovery-check') && phase === 'TRAFFIC_BLOCKED' &&
    !extra.length && digest(approvalSha256) && digest(maintenanceSha256) &&
    repository === '/opt/sabalanerp' && sessionPath === path.join(reports, 'active-deployment-session.json') &&
    /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId) && valid(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
  assertProtectedLock(repository);
  const controller = await import('./biometric-registry-controller.mjs');
  const enter = recover ? controller.withVerifiedReaderRecoveryObservation : controller.withVerifiedInterruptedDrainObservation;
  if (typeof enter !== 'function')
    throw new Error('BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE');
  const { before } = beforeReaderDrain(false);
  const request = Object.freeze({ repository, sessionPath, command, phase, approvalSha256, maintenanceSha256,
    deploymentId, releaseId, targetCommit, heartbeat: before.previousHash, installation: null });
  const unchanged = () => {
    assertProtectedLock(repository);
    assert.deepEqual(observeSession(), before);
    assert.ok(!stat(pointer) && !stat(registryRoot) && !stat(path.join(reports, 'biometric-registry.prepared.json')));
  };
  unchanged();
  let entered = false, verifiedUntil;
  await enter(request, async owner => {
    assert.ok(!entered);
    entered = true;
    unchanged();
    if (recover) {
      await recoverInterruptedReaders(owner, request);
      assert.equal(await owner.assertOwnership(), true);
      unchanged();
      return;
    }
    const { expiresAt } = await interruptedReaderRecovery(owner, request);
    assert.equal(await owner.assertOwnership(), true);
    unchanged();
    verifiedUntil = expiresAt;
  });
  unchanged();
  // Exit status alone reports verification. Never export a restart plan.
  assert.ok(entered && (recover || (Number.isSafeInteger(verifiedUntil) && verifiedUntil > Date.now() + 30000)));
}

// Read-only at the checkpoint cut. The existing record owner and the
// checkpoint consumer still authenticate and bind the actual registry backup.
async function verifySmsCheckpointBoundary() {
  assert.ok(process.argv.length === 9 && repository === '/opt/sabalanerp' &&
    sessionPath === path.join(repository, 'reports/deploy/active-deployment-session.json') &&
    phase === 'SERVICES_DRAINED' && deploymentId === 'deploy-' + releaseId &&
    /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
  const before = observeSession();
  const current = enrollment();
  const verified = before.rows.filter(row => row.event === receipt);
  const heartbeat = before.rows.at(-1);
  assert.equal(heartbeat.event, 'lease-heartbeat');
  let expires = Date.parse(heartbeat.details.leaseExpiresAt);
  if (current) {
    const {initial, current:live, ...session} = observe();
    assert.deepEqual(session, before);
    assert.deepEqual(live, current);
    assert.deepEqual(initial, current);
    assert.equal(verified.length, 1);
    const [{phase:cut, details}] = verified;
    assert.ok(cut === phase && details.releaseId === releaseId && details.targetCommit === targetCommit &&
      details.generation === current.generation && details.recoveryReference === current.recoveryReference &&
      valid(details.checkpointReference) && details.checkpointReference !== current.recoveryReference &&
      Number.isSafeInteger(details.expiresAt));
    expires = Math.min(expires, details.expiresAt);
  } else {
    const first = before.rows[0].details;
    assert.equal(first?.protectedConfigurationRequired, undefined);
    assert.equal(first?.protectedConfiguration, undefined);
    assert.equal(verified.length, 0);
    assert.ok(!stat(path.join(reports, 'biometric-registry.prepared.json')) &&
      before.rows.every(row => !row.event.startsWith('biometric-installation-')));
    if (before.rows.some(row => row.event === inventoryEvent || row.event === drainEvent) ||
        stat(drainIntentPath())) {
      // Only a completed drain can carry an installation across the
      // checkpoint. A partial inventory still belongs to recovery.
      const request = {command, maintenanceSha256:first.maintenanceImages.planSha256,
        heartbeat:before.previousHash};
      const rollback = rollbackBinding(first);
      const prior = recordedReaderInventory(before, request, rollback);
      assert.ok(prior.closure && digest(prior.closureSha256));
      const intent = JSON.parse(readPinnedContent(drainIntentPath(), undefined,
        {privatePlan:true, maximum:65536}));
      assert.notEqual(intent.admission, prior.closure.independentReadback);
      const pin = verifyDrainIntent(before, prior, intent, request);
      const closure = before.rows.find(row => row.event === drainEvent);
      const record = JSON.parse(readPinnedContent(path.join(reports, 'frontend-drain-' + deploymentId + '.json'),
        undefined, {privatePlan:true, maximum:16384}));
      assert.ok(record.deploymentId === deploymentId && record.targetCommit === targetCommit &&
        record.maintenanceSha256 === request.maintenanceSha256 && record.readerClosure === closure.hash &&
        record.readerIntent === pin);
      assert.deepEqual(record.frontends.map(row => row.service), ['frontend','frontend-green']);
      assert.equal(new Set(record.frontends.map(row => row.container)).size, 2);
      for (const row of record.frontends) {
        assert.ok(digest(row.container) && /^sha256:[a-f0-9]{64}$/.test(row.image));
        const projection = '[{{json .Id}},{{json .Name}},{{json .Image}},{{json .State.StartedAt}},' +
          '{{json .RestartCount}},{{json .State.Status}},{{json .State.ExitCode}},{{json .State.OOMKilled}}]';
        const raw = execFileSync('/usr/bin/docker', ['--host=unix:///var/run/docker.sock',
          'inspect','--type=container','--format',projection,row.container], {encoding:'utf8',
          env:{PATH:'/usr/bin:/bin'}, stdio:['ignore','pipe','pipe'], timeout:8000, maxBuffer:4096});
        assert.deepEqual(JSON.parse(raw), [row.container,'/sabalanerp-' + row.service + '-1',row.image,
          row.startedAt,row.restartCount,'exited',0,false]);
      }
      const guard = async () => {
        assertProtectedLock(repository);
        assert.ok(expires > Date.now() + 30000 && !enrollment());
        assert.deepEqual(observeSession(), before);
        assert.equal(rollbackBinding(first), rollback);
        assert.equal(verifyDrainIntent(before, prior, intent, request), pin);
      };
      const terminal = await readerInventory(request, rollback, guard, prior.inventory, true);
      assert.deepEqual(terminal, prior.closure.terminalClaims);
      await guard();
    }
  }
  assert.ok(expires > Date.now() + 30000);
  maintenanceGuard(before, expires)();
  assert.deepEqual(enrollment(), current);
  assertProtectedLock(repository);
}

// The render is read-only. Staging also requires the live systemd parent,
// a checked recovery handoff and a separate response for every durable step.
async function releaseWorkerCut() {
  assert.deepEqual(process.execArgv, ['--input-type=module']);
  assert.ok(process.argv.length === 9 && repository === '/opt/sabalanerp' &&
    sessionPath === path.join(repository, 'reports/deploy/active-deployment-session.json') &&
    phase === 'RELEASE_STARTED' && deploymentId === 'deploy-' + releaseId &&
    /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) && /^[a-f0-9]{40}$/.test(targetCommit));
  const before = observeSession();
  const current = enrollment();
  const beat = before.rows.at(-1);
  assert.ok(current?.generation === 1 && beat.phase === phase && beat.event === 'lease-heartbeat');
  const expires = Date.parse(beat.details.leaseExpiresAt);
  const check = maintenanceGuard(before, expires);
  check();
  const raw = process.env.SABALAN_RELEASE_RENDER_FD;
  delete process.env.SABALAN_RELEASE_RENDER_FD;
  assert.match(raw, /^[1-9][0-9]{0,6}$/);
  const fd = Number(raw);
  assert.ok(fd > 2 && fd !== 9 && fs.fstatSync(fd).isFIFO());
  const frame = Buffer.alloc(1025);
  let length;
  try {
    length = fs.readSync(fd, frame);
    assert.ok(length > 0 && length <= 1024 && fs.readSync(fd, frame, length, 1, null) === 0);
  } finally { fs.closeSync(fd); }
  const {renderEnrolledRelease, stageEnrolledRelease} = await import('./biometric-registry-host.mjs');
  const run = command === 'release-worker-stage' ? stageEnrolledRelease : renderEnrolledRelease;
  const result = await run({command, action:'verify', repository, sessionPath,
    deploymentId, releaseId, targetCommit, phase}, frame.subarray(0,length));
  assert.ok(digest(result));
  check();
  assert.deepEqual(enrollment(), current);
  process.stdout.write(result);
}

// A private bootstrap can request only a comparison. It must preload
// and close an anonymous pipe before launch, under the original FD 9.
async function comparePc03() {
  assert.ok(repository === '/opt/sabalanerp' &&
    sessionPath === path.join(repository, 'reports/deploy/active-deployment-session.json'));
  assertProtectedLock(repository);
  assert.ok(fs.fstatSync(3).isFIFO() && /^pipe:\[\d+\]$/.test(fs.readlinkSync('/proc/self/fd/3')));
  const flags = /^flags:\s+([0-7]+)$/m.exec(fs.readFileSync('/proc/self/fdinfo/3', 'utf8'));
  assert.ok(flags && (Number.parseInt(flags[1], 8) & (fs.constants.O_NONBLOCK | 3)) === fs.constants.O_NONBLOCK);
  const {nativePc03Owner} = await import('./biometric-registry-host.mjs');
  const {consumePc03Frame, preflightNativePc03} = await import('./biometric-pc03.mjs');
  const before = observeSession();
  const owner = await nativePc03Owner();
  const request = {command, maintenanceSha256:owner.maintenanceSha256, heartbeat:owner.anchor};
  const guard = async () => {
    await owner.guard();
    assert.deepEqual(observeSession(), before);
    assert.ok(before.previousHash === owner.anchor);
  };
  const observePair = () => readerInventory(request, owner.rollback, guard);
  const initial = await observePair();
  const frame = Buffer.alloc(4097);
  let comparison;
  try {
    const length = fs.readSync(3, frame);
    assert.ok(length > 0 && length < frame.length && fs.readSync(3, frame, length, 1, null) === 0);
    consumePc03Frame(frame.subarray(0, length), provisioningJson => {
      comparison = preflightNativePc03({...initial, baseJson:owner.composeBase(), provisioningJson});
    });
  } finally {
    frame.fill(0);
    fs.closeSync(3);
  }
  const fresh = await observePair();
  assert.ok(same(initial.inventory, fresh.inventory));
  comparison.verifyOriginal(fresh.rows);
  await guard();
  process.stdout.write(comparison.bindingSha256());
}

let returnedFrame;
async function restoreEnrolled() {
  const stopSha256=process.env.SABALAN_CANDIDATE_STOP_SHA256;
  delete process.env.SABALAN_CANDIDATE_STOP_SHA256;
  if(stopSha256!==undefined) assert.ok(digest(stopSha256) && ['RELEASE_STARTED','GATES_PASSED'].includes(phase));
  const maintenanceSha256 = process.argv[9];
  assert.ok(process.argv.length === 10 && digest(maintenanceSha256) && fs.fstatSync(1).isFIFO());
  const {restoreEnrolledCarriers} = await import('./biometric-registry-host.mjs');
  const {bindReturnJournal} = await import('./erp-enrolled-return-journal.mjs');
  const before = observeSession();
  let writer, frame;
  const rows = await restoreEnrolledCarriers({command,repository,sessionPath,deploymentId,releaseId,stopSha256,
    targetCommit,phase,maintenanceSha256,action:'return'}, Object.freeze({
    snapshot() {
      if (writer) return writer.snapshot();
      assert.deepEqual(observeSession(),before);
      return structuredClone(before);
    },
    async restore({transition,session,cut,decision,expires,checkLiveHost}) {
      assert.ok(stopSha256===undefined && !writer && checkLiveHost() === true);
      const {inventory,prior,inventorySha256,recoveryReference} = cut;
      writer = bindReturnJournal({session,before,cut,decision,expires,observe:observeSession,append});
      writer.prepare();
      await vacate(transition, () => {
        assert.ok(checkLiveHost() === true && writer.prefix().size === 0);
      });
      await withLegacySubmit({transition,recorder:writer,before,inventory,prior,checkLiveHost,mode:enrolledSubmit});
      await transition.recheck();
      assert.ok(checkLiveHost() === true && writer.prefix().size === 2);
      const journalAnchor = writer.finish();
      frame = {format:'sabalan-enrolled-rollback-carriers/v1',deploymentId,releaseId,targetCommit,phase,
        inventorySha256,recoveryReference,journalAnchor,carriers:inventory.carriers};
    }
  }));
  if(stopSha256!==undefined) {
    assert.ok(!writer && !frame && rows.stopSha256===stopSha256 && rows.format==='sabalan-candidate-stop-approval/v1');
    returnedFrame=Buffer.from(JSON.stringify(rows));
    return;
  }
  assert.equal(rows.length,2);
  returnedFrame = returnedBytes(frame,rows,writer.prefix(),writer);
}

function returnedBytes(frame,rows,ids,writer) {
  frame.carriers = frame.carriers.map(({service,id:originalId,image}) => {
    const id = ids.get(service);
    const item = rows.find(candidate=>candidate.Id === id);
    const labels = item.Config.Labels, state = item.State;
    const row = [item.Id,item.Image,item.Name,labels['com.docker.compose.project'],
      labels['com.docker.compose.service'],labels['com.docker.compose.oneoff'],state.Status,state.Pid,
      state.ExitCode,state.OOMKilled,state.Running,state.Restarting,state.Paused,state.Dead,state.Error,
      state.StartedAt,state.FinishedAt,item.RestartCount];
    const zero = '0001-01-01T00:00:00Z';
    assert.deepEqual(row,[id,image,'/sabalanerp-'+service+'-1','sabalanerp',service,'False','created',
      0,0,false,false,false,false,false,'',zero,zero,0]);
    assert.equal(item.HostConfig.RestartPolicy.Name,'no');
    return {service,originalId,id,image,row};
  });
  assert.equal(writer.snapshot().previousHash,frame.journalAnchor);
  return Buffer.from(JSON.stringify(frame));
}

async function restoreEarly() {
  const maintenanceSha256 = process.argv[9];
  assert.ok(process.argv.length === 10 && digest(maintenanceSha256) && fs.fstatSync(1).isFIFO() &&
    phase === 'MUTATION_STARTED' && !stat(pointer) && !stat(path.join(reports,'biometric-registry.prepared.json')));
  const {restoreEarlyCarriers} = await import('./biometric-registry-host.mjs');
  const before = observeSession();
  let writer, frame, ids;
  const rows = await restoreEarlyCarriers({command,repository,sessionPath,deploymentId,releaseId,
    targetCommit,phase,maintenanceSha256,action:'return'}, Object.freeze({
    snapshot() {
      if (writer) return writer.snapshot();
      assert.deepEqual(observeSession(),before);
      return structuredClone(before);
    },
    async restore({transition,prior,inventory,checkLiveHost}) {
      assert.ok(!writer && checkLiveHost() === true);
      const {plan} = transition;
      writer = legacyCreationRecorder({before,plan,prior,checkLiveHost});
      assert.ok(writer.prepare());
      await writer.restoreVacant(transition);
      await transition.recheck();
      const saved = writer.snapshot();
      ids = legacyJournalPrefix({plan,inventory,prior,before:before.rows,rows:saved.rows});
      assert.equal(ids.size,plan.readers.length);
      frame = {format:'sabalan-early-rollback-carriers/v1',deploymentId,releaseId,targetCommit,phase,
        inventorySha256:prior.inventorySha256,workerReference:prior.reference,journalAnchor:saved.previousHash,
        carriers:inventory.carriers.filter(item=>ids.has(item.service))};
    }
  }));
  assert.ok(rows.length === 2 && !stat(pointer) && !stat(registryRoot));
  returnedFrame = returnedBytes(frame,rows,ids,writer);
}

export function releaseEnrolledReturn() {
  assert.ok(['early-rollback-carriers','enrolled-rollback-carriers'].includes(command) && !process.exitCode && fs.fstatSync(1).isFIFO() &&
    returnedFrame?.length <= 8192);
  const bytes = returnedFrame;
  returnedFrame = undefined;
  process.stdout.write(bytes);
}

async function main() {
  if (command === 'early-rollback-carriers') return restoreEarly();
  if (command === 'enrolled-rollback-carriers') return restoreEnrolled();
  if (command === 'pc03-preflight') return comparePc03();
  if (['release-worker-render','release-worker-stage'].includes(command)) return releaseWorkerCut();
  if (command === 'sms-checkpoint-boundary') return verifySmsCheckpointBoundary();
  if (command === 'installation-drain-recovery-check') return interruptedDrainCommand();
  if (command === 'installation-drain-recover') return interruptedDrainCommand(recoveryExecution);
  if (['inspect-installation', 'inspect-early-installation', 'reconcile-installation-pointer'].includes(command))
    return installationUnderHold();
  // Preflight under the pinned launcher precedes session creation. None
  // of these commands can stop a reader, stage a carrier or enroll a host.
  if (['installation-preflight', 'installation-inventory', 'installation-drain-check',
    'installation-drained', 'installation-prepare'].includes(command)) return install();
  // Dispatch this operation only from the module bootstrap. Invocation
  // shape confers no authority. install() independently authenticates the
  // installed plan, current lock, recovery owner and one-use stop decision.
  if (['installation-drain','installation-stage','installation-initialize'].includes(command)) {
    assert.deepEqual(process.execArgv, ['--input-type=module']);
    return install();
  }
  // No unrecognized installation command may fall through to ordinary verification.
  if (command.startsWith('installation-')) throw new Error('BIOMETRIC_INSTALLATION_HANDOFF_UNAVAILABLE');
  const current = enrollment();
  if (command === 'legacy' || (command === 'status' && !current)) {
    assert.equal(current, null);
    if (command === 'legacy') assertProtectedLock(repository);
    // A resumed operation must not silently lose enrollment if both files disappear.
    if (stat(sessionPath)) {
      const first = readPinnedContent(journal, undefined, { maximum: 16 * 1024 ** 2 }).toString().split('\n', 1)[0];
      assert.equal(JSON.parse(first).details?.protectedConfigurationRequired, undefined);
    }
    if (command === 'status') process.stdout.write('legacy');
    return;
  }
  assert.ok(current);
  // Only the reviewed operations bundle may provide the live host bootstrap.
  // Never import a path from the deployment session or reconstruct an authority
  // from serialized claims. Missing provisioning blocks before maintenance.
  const { withDeploymentRegistry, withBiometricDeploymentAuthority,
    withVerifiedDeploymentOwner, withVerifiedBiometricCompose } = await import('./biometric-registry-controller.mjs');
  if (typeof withVerifiedDeploymentOwner !== 'function' || typeof withVerifiedBiometricCompose !== 'function') {
    throw new Error('BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE');
  }
  assert.ok([withDeploymentRegistry, withBiometricDeploymentAuthority]
    .every(fn => typeof fn === 'function'));
  const { withBiometricCarriers } = await import('./biometric-registry-binding.mjs');
  const { runBiometricOperation } = await import('./biometric-registry-operations.mjs');
  const { readBack } = await import('./biometric-registry-checkpoint.mjs');
  if (command === 'status') return void process.stdout.write('protected');
  const enrolling = command === 'verify-enrollment';
  function observeBound() {
    if (!enrolling) return observe();
    assert.deepEqual(process.execArgv, ['--input-type=module']);
    const snapshot = observeSession();
    const {rows} = snapshot;
    const pinned = enrollment();
    const installs = rows.filter(row => row.event === 'biometric-installation-completed');
    assert.ok(phase === 'GATES_PASSED' && pinned?.generation === 1 && installs.length === 1 &&
      installs[0].details.recoveryReference === pinned.recoveryReference &&
      !Object.hasOwn(rows[0].details, 'protectedConfigurationRequired') &&
      !Object.hasOwn(rows[0].details, 'protectedConfiguration') && !rows.some(row => row.event === receipt));
    maintenanceGuard(snapshot, Date.parse(rows.at(-1).details.leaseExpiresAt))();
    return {...snapshot, current:pinned};
  }
  const before = observeBound();
  const baseline = enrolling ? current : before.initial;
  if (command === 'prepared') return;
  assert.deepEqual(before.current, current);
  const heartbeat = before.rows.at(-1);
  assert.ok(heartbeat.event === 'lease-heartbeat' && Date.parse(heartbeat.details.leaseExpiresAt) > Date.now());
  if (command === 'compose') return composeUnderLease(withVerifiedBiometricCompose, before);
  const unchanged = command === 'unchanged';
  const rollback = phase === 'ROLLBACK_STARTED';
  const record = command === 'record';
  if (unchanged) {
    assert.ok(['LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
      'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'].includes(phase));
    assert.ok(!before.rows.some(row => ['MUTATION_STARTED', 'ROLLBACK_STARTED', 'TRAFFIC_OPENED'].includes(row.phase)));
  } else assert.ok(enrolling ? phase === 'GATES_PASSED' : record ? rollback || phase === 'SERVICES_DRAINED' :
    command === 'verify' && (rollback || ['REMOTE_CHECKPOINT_VERIFIED', 'GATES_PASSED'].includes(phase)));
  if (!unchanged) assert.equal(before.rows.filter(row => row.event === 'phase-transition').at(-1)?.phase, phase);
  const receipts = before.rows.filter(row => row.event === receipt);
  if (unchanged) assert.ok(receipts.length <= 1);
  else assert.equal(receipts.length, Number(rollback) + Number(!record && !enrolling));
  for (const [index, row] of receipts.entries()) {
    const pin = index ? current : before.initial;
    assert.ok(row.phase === (index ? 'ROLLBACK_STARTED' : 'SERVICES_DRAINED') &&
      row.details.releaseId === releaseId && row.details.targetCommit === targetCommit &&
      row.details.recoveryReference === pin.recoveryReference && row.details.generation === pin.generation &&
      row.details.checkpointReference === receipts[0].details.checkpointReference);
  }
  const action = unchanged || receipts.length ? 'verify' : 'checkpoint';
  const context = Object.freeze({ repository, sessionPath, deploymentId, releaseId, targetCommit, phase, action });
  // The registry owner binds the pinned recovery adapter to this action,
  // authenticates admission and seals the returned evidence before releasing custody.
  let entered = false, completed = false, bound = false, finalized = false;
  let details;
  let admittedUntil = Infinity;
  const work = async ({ lease, registry }) => {
    assert.ok(!entered && lease.releaseId === releaseId && lease.recoveryReference === current.recoveryReference);
    entered = true;
    const controller = { withProtectedLease: async (requested, id, work) => {
      assert.ok(requested === action && id === undefined && await lease.assertOwnership() === true);
      return work(lease);
    } };
    const result = await withBiometricCarriers(lease, registry,
      () => runBiometricOperation(controller, registry, action));
    assert.equal(result.operationId, lease.operationId);
    if (action === 'verify') assert.equal(result.reference, current.recoveryReference);
    // The shared lease seals the completed audit entry before any deployment
    // review. An unchanged release returns that seal without requesting a cut.
    const evidence = await lease.evidence();
    assert.ok(evidence.generation === current.generation && evidence.recoveryReference === current.recoveryReference &&
      typeof evidence.journalAnchor === 'string' && /^[a-f0-9]{64}$/.test(evidence.journalAnchor));
    if (unchanged) {
      // No new cut is authorized while aborting an unchanged release.
      assert.ok(await lease.assertOwnership() === true);
      assert.deepEqual(observeBound(), before);
      completed = true;
      return evidence;
    }
    const checkpointReference = receipts.length ? receipts[0].details.checkpointReference : result.reference;
    assert.ok(valid(checkpointReference) && checkpointReference !== current.recoveryReference &&
      checkpointReference !== baseline.recoveryReference);
    // Compare the historical cut to its original committed state, never restore it over a newer one.
    await readBack(lease, checkpointReference, await readBack(lease, baseline.recoveryReference));
    const binding = Object.freeze({ deploymentId, releaseId, targetCommit, phase, checkpointReference, ...current });
    // The pinned verifier must authenticate the exact cut as well as carrier admission.
    const proof = await lease.verifyBiometricAdmission(binding);
    assert.deepEqual(proof.deployment, binding);
    assert.ok(proof.format === 'sabalan-biometric-carriers/v1' && proof.target === 'production' &&
      proof.releaseId === releaseId && proof.operationId === lease.operationId &&
      proof.recoveryReference === current.recoveryReference);
    const { encryptedBackup, independentReadback, restore, independentAdmission, expiresAt } = proof;
    assert.ok([encryptedBackup, independentReadback, restore, independentAdmission].every(
      value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
    assert.ok(await lease.currentBiometricReference() === current.recoveryReference &&
      await lease.assertOwnership() === true && Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
    admittedUntil = expiresAt;
    if (record) details = { format: 'sabalan-protected-configuration/v1', releaseId, targetCommit,
      checkpointReference, ...current, encryptedBackup, independentReadback, restore, independentAdmission, expiresAt };
    else assert.deepEqual(observeBound(), before);
    completed = true;
    return evidence;
  };

  // Each CLI invocation acquires its own in-process authority under inherited
  // FD 9. The host resolves identity, storage and verifier independently of
  // this request. Return the audit evidence to that owner for durable sealing.
  assert.ok(repository === '/opt/sabalanerp' && /^[a-f0-9]{40}$/.test(targetCommit) &&
    sessionPath === path.join(reports, 'active-deployment-session.json'));
  await withVerifiedDeploymentOwner(Object.freeze({ ...context, command }), async runtime => {
    assert.ok(!bound && runtime.reports === reports && runtime.deploymentId === deploymentId &&
      runtime.releaseId === releaseId && await runtime.assertOwnership() === true);
    bound = true;
    assert.equal(runtime.command, command);
    const evidence = await withBiometricDeploymentAuthority(runtime,
      () => withDeploymentRegistry(context, work));
    // The controller has rechecked the seal, fleet and any required independent
    // decision. Only record may append to the deployment journal.
    assert.ok(completed && await runtime.assertOwnership() === true && Date.now() < admittedUntil);
    if (record) append(before, details);
    else assert.deepEqual(observeBound(), before);
    finalized = true;
    return evidence;
  });
  assert.ok(finalized && Date.now() < admittedUntil);
  assert.deepEqual(enrollment(), current);
}

try { await main(); } catch (error) {
  console.error(command === 'installation-drained' ? 'BIOMETRIC_CLOSURE_' + closureLocation
    : command === 'inspect-early-installation' &&
    /^(?:BIOMETRIC_ENROLLMENT_(?:(WORKER|API)_(CENSUS_GAP|CREATED_PEER_EXITED)|PAIR_CREATED)|ERP_LEGACY_(?:INTENT_ONLY|RECREATED_(PARTIAL|STOPPED)))_HOLD$/.test(error?.message)
    ? error.message : error?.message === 'BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE'
    ? 'BIOMETRIC_HOST_AUTHORITY_UNAVAILABLE'
    : 'Protected configuration ownership or independent verification failed.');
  process.exitCode = 1;
}
