import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { BrowserOperationJournal } from '../../deploy/scripts/browser-operation-journal.mjs';
import { BROWSER_SUPPORT_MS } from '../../deploy/scripts/browser-release-routing.mjs';
import { BrowserRoutingPublicationLock, BrowserRoutingStore } from '../../deploy/scripts/browser-routing-store.mjs';
import { archiveDetachedErpEpoch, combineErpEpochHistory, readErpFrontendHistory } from '../../deploy/scripts/erp-edge-epochs.mjs';
import { transitionIngress } from '../../deploy/scripts/erp-edge-transition.mjs';
import { sha } from '../../deploy/scripts/qualified-erp-artifacts.mjs';
import { readBrowserServingImages } from '../../deploy/scripts/storage-preflight.mjs';

const digest = value => value.repeat(64);
const image = value => 'sha256:' + digest(value);
const build = (id, tag, slotId = 'frontend_blue') => ({ id, application: 'erp', image: image(tag), slotId,
  manifestSha256: digest(tag), assets: [], actionIds: [], retiredAt: null, supportUntil: null });
const backend = tag => ({ slotId: 'backend_single', image: image(tag), manifestSha256: digest(tag) });
const promoted = build('erp_qualified', '5', 'frontend_green');

if (!process.argv[2]) {
  test('separate protected baselines preserve promotion history and the full detached support window', () => {
    const promotion = { build: promoted, predecessor: digest('a'), publicationSha256: digest('b') };
    const history = () => ({ promotedFrontends: new Map([[promoted.id, promotion]]), retiredFrontends: new Map() });
    const epoch = { history: history(), builds: [promoted], journalSha256: digest('c'),
      finishedAt: 1699913600000, supportUntil: 1700000000000 };
    const next = { promotedFrontends: new Map(), retiredFrontends: new Map() };
    const combined = combineErpEpochHistory([epoch], next);
    assert.deepEqual(combined.promotedFrontends.get(promoted.id), promotion);
    assert.equal(combined.retiredFrontends.get(promoted.id).publicationSha256, epoch.journalSha256);
    assert.equal(Date.parse(combined.retiredFrontends.get(promoted.id).build.supportUntil), epoch.supportUntil);
    assert.equal(next.retiredFrontends.size, 0);
    assert.throws(() => combineErpEpochHistory([epoch], history()), /DUPLICATE/);
  });

  test('a second ordinary direct release archives the fallback epoch before Nginx replacement and fresh adoption', {
    skip: process.platform !== 'linux' || process.getuid() !== 0,
  }, () => {
    const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-edge-epochs-'));
    try {
      fs.mkdirSync(path.join(repository, '.deploy-state'), { mode: 0o700 });
      const fd = fs.openSync(path.join(repository, '.deploy-state/deployment.lock'), 'wx+', 0o600);
      try {
        flock(fd);
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), repository], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', fd],
        });
        assert.equal(child.status, 0, child.stderr || child.stdout);
      } finally { fs.closeSync(fd); }
    } finally { fs.rmSync(repository, { recursive: true, force: true }); }
  });
}

function flock(fd) {
  assert.equal(spawnSync('flock', ['-nx', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status, 0);
}

async function publishNewEpoch(root, tag, green) {
  for (const dir of ['publications', 'configuration', 'journals/ui', 'journals/api', 'journals/socket']) {
    fs.mkdirSync(path.join(root, dir), { mode: 0o700, recursive: true });
  }
  const file = path.join(root, 'publication.lock');
  const fd = fs.openSync(file, 'wx+', 0o600);
  try {
    flock(fd);
    const stat = fs.fstatSync(fd, { bigint: true });
    const lock = new BrowserRoutingPublicationLock({ file, descriptor: fd,
      identity: { device: String(stat.dev), inode: String(stat.ino), ownerUid: 0 } });
    const store = new BrowserRoutingStore({ directory: path.join(root, 'publications'), publicationLock: lock,
      assertReleaseOwnership: () => lock.assertOwned() });
    const initial = await store.bootstrapErpFrontend(build('erp_initial_' + tag, tag), backend(tag));
    assert.equal(initial.generation, 1);
    await store.promoteErpFrontend(green, backend(tag), initial.publicationSha256);
    const publication = await store.readPublication();
    assert.equal(publication.generation, 2);
    assert.equal(publication.registry.current.erp, green.id);
    fs.writeFileSync(path.join(root, 'adopted.json'), JSON.stringify({ format: 'sabalan-erp-edge-adoption/v1',
      publicationSha256: initial.publicationSha256, edgeImage: image(tag) }), { mode: 0o400 });
    return publication;
  } finally { fs.closeSync(fd); }
}

function terminalJournal(directory, id, plan, finishedAt) {
  let previousHash = null;
  const entries = [
    { phase: 'PREFLIGHT', event: 'deployment-prepared', details: { maintenanceImages: { planSha256: plan } } },
    { phase: 'GATES_PASSED', event: 'phase-transition' },
    { phase: 'TRAFFIC_OPENED', event: 'phase-transition' },
    { phase: 'COMPLETED', event: 'deployment-finished' },
  ].map((entry, index) => {
    const row = { ...entry, deploymentId: id, sequence: index + 1, previousHash, at: new Date(finishedAt).toISOString() };
    previousHash = sha(JSON.stringify(row));
    return JSON.stringify({ ...row, hash: previousHash });
  });
  fs.writeFileSync(path.join(directory, id + '.journal.jsonl'), entries.join('\n') + '\n', { mode: 0o600 });
  return previousHash;
}

async function drive(repository) {
  const state = path.join(repository, '.deploy-state');
  const root = path.join(state, 'erp-blue-green');
  const report = path.join(repository, 'reports');
  const journalRoots = [report];
  const sessionFile = path.join(report, 'active-deployment-session.json');
  fs.mkdirSync(report, { mode: 0o700 });
  // The predecessor's support window has elapsed, as required by fallback.
  const now = Date.now;
  Date.now = () => now() - 3 * BROWSER_SUPPORT_MS;
  let previous;
  try { previous = await publishNewEpoch(root, '1', promoted); } finally { Date.now = now; }
  const deploymentId = 'deploy-fallback-native';
  const planSha256 = digest('b');
  let ingress = { id: digest('c'), owner: deploymentId, route: 'edge' };
  const phase = phase => fs.writeFileSync(sessionFile, JSON.stringify({ deploymentId, phase, maintenanceImages: { planSha256 } }), { mode: 0o600 });
  const transition = mode => transitionIngress(mode, repository, sessionFile, () => ingress);
  phase('SERVICES_DRAINED');
  await transition('begin-detach');
  ingress = { ...ingress, id: digest('d'), route: 'direct' };
  phase('GATES_PASSED');
  await transition('ready');
  const finish = Date.now();
  const terminal = terminalJournal(report, deploymentId, planSha256, finish);
  fs.unlinkSync(sessionFile);
  ingress = { ...ingress, owner: null };
  await transition('reconcile');

  const greenId = digest('e');
  const mount = (name, destination, RW) => ({ Type: 'bind', Source: path.join(root, name), Destination: destination, RW });
  const privateContainer = (id, frontendImage, service, ports, networks, mounts = []) => ({ Id: id, Image: frontendImage,
    State: { Running: true, Status: 'running', Pid: 42, StartedAt: new Date().toISOString() }, RestartCount: 0,
    Config: { Entrypoint: ['node', '/opt/sabalan-edge/erp-blue-green-edge-service.mjs'], Labels: {
      'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': service, 'com.docker.compose.oneoff': 'False',
      'io.sabalan.browser.build-id': promoted.id,
    } }, Mounts: mounts, HostConfig: { ReadonlyRootfs: true, PortBindings: ports, Memory: 768 * 1024 ** 2 },
    NetworkSettings: { Networks: Object.fromEntries(networks.map(name => ['sabalanerp_' + name, {}])) } });
  const oldEdgeId = digest('f');
  const oldEdge = privateContainer(oldEdgeId, image('1'), 'erp-release-edge', {}, ['app_network', 'erp_edge_ingress'], [
    mount('configuration', '/run/sabalan-erp-edge', false), mount('publications', '/run/sabalan-erp-publications', false),
    mount('journals', '/app/erp-edge-journals', true), mount('scripts', '/opt/sabalan-edge', false),
  ]);
  const green = privateContainer(greenId, promoted.image, 'frontend-green', { '3000/tcp': [] }, ['app_network']);
  const containers = new Map([[oldEdgeId, oldEdge], [greenId, green]]);
  const mutations = [];
  let interruptRemoval = true;
  function docker([command, ...args]) {
    if (command === 'exec') return '';
    if (command === 'ps') {
      const service = args.find(arg => arg.startsWith('label=com.docker.compose.service='))?.split('=').at(-1);
      return [...containers.values()].filter(row => service ? row.Config.Labels['com.docker.compose.service'] === service : row.State.Running)
        .map(row => row.Id).join('\n');
    }
    if (command === 'inspect') return JSON.stringify([containers.get(args[0])]);
    if (command === 'network') {
      const name = args[1].slice('sabalanerp_'.length);
      return JSON.stringify([{ Internal: true, Driver: 'bridge', Scope: 'local',
        Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.network': name },
        Containers: Object.fromEntries([...containers].filter(([, row]) => row.State.Running
          && Object.hasOwn(row.NetworkSettings.Networks, args[1])).map(([id]) => [id, {}])),
      }]);
    }
    const id = args.at(-1);
    mutations.push([command, id]);
    if (command === 'stop') Object.assign(containers.get(id).State, { Running: false, Status: 'exited' });
    else if (command === 'rm') {
      if (interruptRemoval) { interruptRemoval = false; throw Error('rehearsed interruption after stop'); }
      containers.delete(id);
    } else assert.fail(command);
    return '';
  }
  const archive = () => archiveDetachedErpEpoch(repository, sessionFile, {
    observeIngress: () => ingress, runDocker: docker, readProcess: () => [...containers.keys()].join('\n'),
  });
  const detachedIngress = ingress;
  const nextDirectIngress = { ...ingress, id: digest('9') };
  ingress = nextDirectIngress;
  await assert.rejects(archive(), /DIRECT_INGRESS_CHANGED/);
  ingress = detachedIngress;
  const activeHold = path.join(state, 'system-recovery-backup-active.json');
  fs.writeFileSync(activeHold, 'hold');
  await assert.rejects(archive(), /PROTECTED_OPERATION_ACTIVE/);
  fs.unlinkSync(activeHold);
  terminalJournal(report, deploymentId, digest('c'), finish);
  await assert.rejects(archive());
  assert.equal(terminalJournal(report, deploymentId, planSha256, finish), terminal);
  const journal = new BrowserOperationJournal({ directory: path.join(root, 'journals/ui'), instanceId: digest('1') });
  await journal.initialize();
  const operation = await journal.begin({ registryIdentity: previous.registryIdentity, generation: previous.generation,
    buildId: promoted.id, slotId: promoted.slotId, image: promoted.image, manifestSha256: promoted.manifestSha256, method: 'GET' });
  await assert.rejects(archive(), /PENDING_BROWSER_OPERATIONS/);
  await journal.complete(operation, 'UPSTREAM_ENDED');
  await assert.rejects(archive(), /CARRIER_NOT_PRIVATE/);
  assert.deepEqual(mutations, []);
  green.HostConfig.PortBindings = {};
  const outbox = path.join(root,'journals/terminal-acks');
  fs.mkdirSync(outbox,{mode:0o700});
  const pending = path.join(outbox,'pending');
  fs.writeFileSync(pending,'preserve');
  await assert.rejects(archive(), /ERP_EDGE_PENDING_TERMINAL_ACK/);
  assert.deepEqual(mutations, []);
  assert.equal(fs.readFileSync(pending,'utf8'),'preserve');
  fs.unlinkSync(pending);
  await assert.rejects(archive(), /interruption after stop/);
  assert.ok(fs.existsSync(path.join(root, 'protected-detach.json')));
  assert.equal(await archive(), true);
  // The next ordinary protected release has now replaced the direct ingress.
  ingress = nextDirectIngress;
  assert.equal(await archive(), false);
  assert.deepEqual(mutations, [['stop', oldEdgeId], ['rm', oldEdgeId], ['rm', oldEdgeId], ['stop', greenId], ['rm', greenId]]);
  assert.ok(fs.existsSync(path.join(state, 'erp-edge-history', terminal, 'journals/socket')));
  assert.deepEqual(new Set(await readBrowserServingImages({ repository, project: 'sabalanerp', containers: [], journalRoots })),
    new Set([image('1'), promoted.image]));
  const after = await publishNewEpoch(root, '2', build('erp_next_frontend', '3', 'frontend_green'));
  assert.notEqual(after.publicationSha256, previous.publicationSha256);
  const history = await readErpFrontendHistory(repository, journalRoots);
  assert.equal(history.promotedFrontends.size, 2);
  assert.equal(history.promotedFrontends.get(promoted.id).publicationSha256, previous.publicationSha256);
  assert.equal(history.retiredFrontends.get(promoted.id).publicationSha256, terminal);
  assert.equal(Date.parse(history.retiredFrontends.get(promoted.id).build.supportUntil), finish + BROWSER_SUPPORT_MS);
  assert.equal(history.promotedFrontends.get('erp_next_frontend').publicationSha256, after.publicationSha256);
}

if (process.argv[2]) await drive(process.argv[2]);
