import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertTerminalAcksIdle } from './erp-edge-retirement-channel.mjs';
import { BrowserOperationJournal } from './browser-operation-journal.mjs';
import { BROWSER_SUPPORT_MS } from './browser-release-routing.mjs';
import { BrowserRoutingStore } from './browser-routing-store.mjs';
import { completion, nativeIngress } from './erp-edge-transition.mjs';
import { erpFrontendService } from './erp-frontend-slots.mjs';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { protectedQaSelectorEnvironment, verifyProtectedErpTarget } from './protected-erp-target.mjs';
import { syncDirectory } from './qualified-erp-artifacts.mjs';

const digest = /^[a-f0-9]{64}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const deploymentId = /^deploy-[A-Za-z0-9_-]{1,160}$/;
const project = 'sabalanerp';
const edge = 'erp-release-edge';
const services = [edge, 'frontend-green', 'frontend-staging'];
const present = file => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
const read = file => JSON.parse(readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 }));
const epochRoot = repository => path.join(repository, '.deploy-state/erp-blue-green');
const historyRoot = repository => path.join(repository, '.deploy-state/erp-edge-history');
const detachFile = root => path.join(root, 'protected-detach.json');
const docker = args => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
  encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
});

function assertPrivateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  assert.ok(stat.isDirectory() && stat.uid === 0 && (stat.mode & 0o777) === 0o700
    && fs.realpathSync(directory) === directory, 'ERP_EDGE_EPOCH_DIRECTORY_UNPROVEN');
}

async function readDetachedEpoch(root, journalRoots) {
  assertPrivateDirectory(root);
  assert.ok(!present(path.join(root, 'ingress-transition.json')), 'ERP_EDGE_EPOCH_TRANSITION_PENDING');
  const proof = read(detachFile(root));
  assert.match(proof.deploymentId, deploymentId);
  assert.match(proof.journalSha256, digest);
  const receipt = read(path.join(root, 'ingress-ready-' + proof.deploymentId + '.json'));
  assert.match(receipt.nginxId, digest);
  assert.match(receipt.transition.planSha256, digest);
  assert.deepEqual(receipt.transition, { operation: 'detach', deploymentId: proof.deploymentId,
    planSha256: receipt.transition.planSha256, predecessor: proof.publicationSha256 });
  assert.equal(receipt.publicationSha256, proof.publicationSha256);
  const matches = journalRoots.filter(directory => present(path.join(directory, proof.deploymentId + '.journal.jsonl')));
  assert.equal(matches.length, 1, 'ERP_EDGE_EPOCH_JOURNAL_UNPROVEN');
  const terminal = completion(path.join(matches[0], 'active-deployment-session.json'), receipt.transition);
  assert.equal(terminal.hash, proof.journalSha256, 'ERP_EDGE_EPOCH_TERMINAL_CHANGED');
  const finishedAt = Date.parse(terminal.at);
  assert.ok(Number.isFinite(finishedAt) && finishedAt <= Date.now(), 'ERP_EDGE_EPOCH_TERMINAL_TIME_UNPROVEN');
  const adoption = read(path.join(root, 'adopted.json'));
  assert.equal(adoption.format, 'sabalan-erp-edge-adoption/v1');
  assert.match(adoption.edgeImage, image);
  const store = new BrowserRoutingStore({ directory: path.join(root, 'publications') });
  const publication = await store.readPublication();
  const history = await store.readErpFrontendHistory();
  assert.equal(publication.publicationSha256, proof.publicationSha256, 'ERP_EDGE_EPOCH_PUBLICATION_CHANGED');
  assert.ok(publication.registry.builds.every(build => build.retiredAt === null || Date.parse(build.supportUntil) <= finishedAt),
    'ERP_EDGE_EPOCH_SUPPORTED_BROWSER_STILL_ATTACHED');
  return { ...proof, receipt, adoption, publication, history, builds: publication.registry.builds,
    finishedAt, supportUntil: finishedAt + BROWSER_SUPPORT_MS };
}

export async function readArchivedErpEpochs(repository, journalRoots) {
  const root = historyRoot(repository);
  if (!present(root)) return [];
  assertPrivateDirectory(root);
  const epochs = [];
  for (const name of fs.readdirSync(root)) {
    assert.match(name, digest, 'ERP_EDGE_EPOCH_ARCHIVE_UNPROVEN');
    const epoch = await readDetachedEpoch(path.join(root, name), journalRoots);
    assert.equal(epoch.journalSha256, name, 'ERP_EDGE_EPOCH_ARCHIVE_CHANGED');
    epochs.push(epoch);
  }
  return epochs.sort((a, b) => a.finishedAt - b.finishedAt || a.journalSha256.localeCompare(b.journalSha256));
}

export function combineErpEpochHistory(archives, current) {
  const combined = { promotedFrontends: new Map(), retiredFrontends: new Map() };
  for (const { history, builds, journalSha256, finishedAt, supportUntil } of [...archives, { history: current, builds: [] }]) {
    for (const [id, promotion] of history.promotedFrontends) {
      assert.ok(!combined.promotedFrontends.has(id), 'ERP_EDGE_EPOCH_DUPLICATE_PROMOTION');
      combined.promotedFrontends.set(id, promotion);
    }
    for (const [id, retirement] of history.retiredFrontends) {
      if (history.promotedFrontends.has(id)) combined.retiredFrontends.set(id, retirement);
    }
    for (const build of builds) {
      if (!history.promotedFrontends.has(build.id)) continue;
      combined.retiredFrontends.set(build.id, { publicationSha256: journalSha256,
        build: { ...build, retiredAt: new Date(finishedAt).toISOString(), supportUntil: new Date(supportUntil).toISOString() } });
    }
  }
  return combined;
}

export async function readErpFrontendHistory(repository, journalRoots) {
  const root = epochRoot(repository);
  const routing = path.join(root, 'publications');
  const archives = await readArchivedErpEpochs(repository, journalRoots);
  if (present(detachFile(root)) && !present(path.join(root, 'ingress-transition.json'))) {
    archives.push(await readDetachedEpoch(root, journalRoots));
  }
  const current = { promotedFrontends: new Map(), retiredFrontends: new Map() };
  if (!present(detachFile(root)) && present(path.join(root, 'adopted.json')) && fs.readdirSync(routing).length
    && !fs.readdirSync(routing).some(name => name.startsWith('.prepared-'))) {
    return combineErpEpochHistory(archives, await new BrowserRoutingStore({ directory: routing }).readErpFrontendHistory());
  }
  return combineErpEpochHistory(archives, current);
}

function inspectCarrier(service, runDocker) {
  const id = runDocker(['ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=' + project,
    '--filter', 'label=com.docker.compose.service=' + service]).trim();
  if (!id) return null;
  assert.match(id, digest, 'ERP_EDGE_EPOCH_AMBIGUOUS_CARRIER');
  const rows = JSON.parse(runDocker(['inspect', id]));
  assert.equal(rows.length, 1, 'ERP_EDGE_EPOCH_AMBIGUOUS_CARRIER');
  const [row] = rows;
  const labels = row.Config.Labels;
  assert.ok(row.Id === id && labels['com.docker.compose.project'] === project && labels['com.docker.compose.service'] === service
    && labels['com.docker.compose.oneoff'] === 'False' && image.test(row.Image), 'ERP_EDGE_EPOCH_CARRIER_IDENTITY_CHANGED');
  return row;
}

function assertPrivateCarrier(row, service, root, epoch, runDocker, readProcess = file => fs.readFileSync(file, 'utf8')) {
  assert.ok(row.HostConfig.ReadonlyRootfs && !row.HostConfig.Privileged && !row.HostConfig.PublishAllPorts
    && !Object.keys(row.HostConfig.PortBindings ?? {}).length && !Object.values(row.NetworkSettings.Ports ?? {}).some(Boolean),
    'ERP_EDGE_EPOCH_CARRIER_NOT_PRIVATE');
  const networks = [project + '_app_network'];
  if (service === edge) {
    assert.equal(row.Image, epoch.adoption.edgeImage, 'ERP_EDGE_EPOCH_EDGE_IMAGE_CHANGED');
    assert.deepEqual(row.Config.Entrypoint, ['node', '/opt/sabalan-edge/erp-blue-green-edge-service.mjs']);
    const rootMounts = [
      ['configuration', '/run/sabalan-erp-edge', false],
      ['publications', '/run/sabalan-erp-publications', false],
      ['journals', '/app/erp-edge-journals', true],
    ];
    assert.equal(row.Mounts.length, rootMounts.length + 1, 'ERP_EDGE_EPOCH_EDGE_MOUNTS_CHANGED');
    for (const [name, destination, writable] of rootMounts) {
      assert.ok(row.Mounts.some(mount => mount.Type === 'bind' && mount.Source === path.join(root, name)
        && mount.Destination === destination && mount.RW === writable), 'ERP_EDGE_EPOCH_EDGE_MOUNTS_CHANGED');
    }
    assert.ok(row.Mounts.some(mount => mount.Type === 'bind' && mount.Destination === '/opt/sabalan-edge' && !mount.RW),
      'ERP_EDGE_EPOCH_EDGE_MOUNTS_CHANGED');
    networks.push(project + '_erp_edge_ingress');
  } else {
    const build = epoch.builds.find(build => erpFrontendService(build.slotId, build.id) === service);
    const buildId = row.Config.Labels['io.sabalan.browser.build-id'];
    const retired = epoch.history.retiredFrontends.get(buildId);
    const attributed = build ?? retired?.build;
    assert.ok(attributed?.id === buildId && attributed.image === row.Image
      && erpFrontendService(attributed.slotId, buildId) === service, 'ERP_EDGE_EPOCH_FRONTEND_NOT_ATTRIBUTABLE');
    if (!build) {
      const retirement = read(path.join(root, 'retiring-' + row.Id + '.json'));
      assert.deepEqual(retirement, { format: 'sabalan-erp-frontend-carrier-retirement/v1', service,
        slotId: attributed.slotId, buildId, predecessor: retired.predecessor,
        carrier: [row.Id, row.Image, row.State.StartedAt, buildId] });
    }
    assert.ok(row.HostConfig.Memory === 768 * 1024 ** 2 && row.Mounts.every(mount => mount.Type === 'tmpfs'
      && ['/tmp', '/app/.next-build/cache'].includes(mount.Destination)), 'ERP_EDGE_EPOCH_CARRIER_NOT_PRIVATE');
  }
  assert.deepEqual(Object.keys(row.NetworkSettings.Networks).sort(), networks);
  if (row.State.Running) {
    assert.ok(row.State.Status === 'running' && row.State.Pid > 1
      && readProcess(`/proc/${row.State.Pid}/cgroup`).includes(row.Id), 'ERP_EDGE_EPOCH_CARRIER_INCARNATION_CHANGED');
    const projectIds = runDocker(['ps', '-q', '--no-trunc', '--filter', 'label=com.docker.compose.project=' + project]).trim().split(/\s+/);
    for (const networkName of networks) {
      const [network] = JSON.parse(runDocker(['network', 'inspect', networkName]));
      assert.ok(network.Scope === 'local' && network.Driver === 'bridge' && network.Labels['com.docker.compose.project'] === project
        && network.Labels['com.docker.compose.network'] === networkName.slice(project.length + 1)
        && Object.hasOwn(network.Containers, row.Id) && Object.keys(network.Containers).every(id => projectIds.includes(id)),
        'ERP_EDGE_EPOCH_CARRIER_NETWORK_CHANGED');
      if (networkName.endsWith('_erp_edge_ingress')) {
        assert.ok(network.Internal && Object.keys(network.Containers).length === 1, 'ERP_EDGE_EPOCH_EDGE_INGRESS_STILL_ATTACHED');
      }
    }
  } else {
    assert.equal(row.State.Status, 'exited', 'ERP_EDGE_EPOCH_CARRIER_STATE_UNPROVEN');
  }
}

async function assertJournalsIdle(root) {
  for (const kind of ['ui', 'api', 'socket']) {
    const journal = new BrowserOperationJournal({ directory: path.join(root, 'journals', kind), instanceId: '0'.repeat(64) });
    await journal.initialize();
    if (kind === 'socket') await journal.bindRetainedSockets(path.join(root, 'publications'));
    const entries = kind === 'socket' ? await journal.socketAdmissionHolds() : await journal.pending();
    assert.equal(entries.length, 0, 'ERP_EDGE_EPOCH_PENDING_BROWSER_OPERATIONS');
  }
  assertTerminalAcksIdle(path.join(root, 'journals'));
}

/** Retire only old private carriers. The detached publication and all of its
 * write evidence change location atomically, before a fresh store can exist. */
export async function archiveDetachedErpEpoch(repository, sessionFile, {
  assertLock = () => assertProtectedLock(repository), observeIngress = nativeIngress, runDocker = docker, readProcess, envFile,
} = {}) {
  const root = epochRoot(repository);
  const history = historyRoot(repository);
  if (!present(detachFile(root))) {
    // A previous attempt can have finished the rename but lost power before
    // syncing its two parent directories. Recheck durability before reuse.
    if (present(history)) {
      assertLock();
      assertPrivateDirectory(history);
      syncDirectory(history);
      syncDirectory(path.dirname(root));
    }
    return false;
  }
  const report = path.dirname(sessionFile);
  const assertIdle = () => {
    assertLock();
    for (const file of [sessionFile, path.join(report, 'active-deployment.jsonl'), path.join(root, 'ingress-transition.json'),
      path.join(path.dirname(root), 'system-recovery-backup-active.json')]) {
      assert.ok(!present(file), 'ERP_EDGE_EPOCH_PROTECTED_OPERATION_ACTIVE');
    }
    const ingress = observeIngress();
    assert.match(ingress.id, digest);
    assert.ok(ingress.owner === null && ingress.route === 'direct', 'ERP_EDGE_EPOCH_DIRECT_INGRESS_REQUIRED');
    runDocker(['exec', ingress.id, 'sh', '-ec', 'f=/app/recovery-coordination/pending-restore.json; test ! -e "$f" && test ! -L "$f"']);
    return ingress.id;
  };
  const nginxId = assertIdle();
  const epoch = await readDetachedEpoch(root, [report]);
  assert.equal(nginxId, epoch.receipt.nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
  await assertJournalsIdle(root);
  try { fs.mkdirSync(history, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  assertPrivateDirectory(history);
  const archived = path.join(history, epoch.journalSha256);
  assert.ok(!present(archived), 'ERP_EDGE_EPOCH_ARCHIVE_COLLISION');

  if (envFile) {
    const attributed = [...epoch.builds,...Array.from(epoch.history.retiredFrontends.values(),entry=>entry.build)];
    for (const service of services.slice(1)) {
      const row = inspectCarrier(service,runDocker);
      if (row && !attributed.some(build=>build.image === row.Image && erpFrontendService(build.slotId,build.id) === service
        && build.id === row.Config.Labels['io.sabalan.browser.build-id'])) {
        const {assertPrivatePreviewIngress,reconcilePreviewCarrier} = await import('./erp-preview-carriers.mjs');
        await reconcilePreviewCarrier({repository,sessionFile,envFile,docker:runDocker,readProcess,
          assertIdle:()=>{
            assert.equal(assertIdle(),nginxId,'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
            assertPrivatePreviewIngress(runDocker,nginxId,'direct');
          }},service,{removeOnly:true});
      }
    }
  }
  const carriers = services.map(service => [service, inspectCarrier(service, runDocker)]);
  const validate = (service, row) => assertPrivateCarrier(row, service, root, epoch, runDocker, readProcess);
  for (const [service, row] of carriers) if (row) validate(service, row);
  const identity = row => [row.Id, row.Image, row.State.StartedAt, row.RestartCount];
  for (const [service, row] of carriers) {
    assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
    const pinned = inspectCarrier(service, runDocker);
    if (!row) {
      assert.equal(pinned, null, 'ERP_EDGE_EPOCH_CARRIER_CHANGED');
      continue;
    }
    assert.ok(pinned, 'ERP_EDGE_EPOCH_CARRIER_CHANGED');
    assert.deepEqual(identity(pinned), identity(row), 'ERP_EDGE_EPOCH_CARRIER_CHANGED');
    validate(service, pinned);
    assertTerminalAcksIdle(path.join(root, 'journals'));
    if (pinned.State.Running) runDocker(['stop', '--time', '30', pinned.Id]);
    assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
    await assertJournalsIdle(root);
    const stopped = inspectCarrier(service, runDocker);
    assert.ok(stopped && !stopped.State.Running, 'ERP_EDGE_EPOCH_CARRIER_STILL_RUNNING');
    assert.deepEqual(identity(stopped), identity(row), 'ERP_EDGE_EPOCH_CARRIER_CHANGED');
    validate(service, stopped);
    assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
    runDocker(['rm', stopped.Id]);
  }
  assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
  assert.ok(services.every(service => !inspectCarrier(service, runDocker)), 'ERP_EDGE_EPOCH_CARRIER_STILL_PRESENT');
  assert.equal((await readDetachedEpoch(root, [report])).journalSha256, epoch.journalSha256);
  assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
  await assertJournalsIdle(root);
  assert.equal(assertIdle(), nginxId, 'ERP_EDGE_EPOCH_DIRECT_INGRESS_CHANGED');
  assertTerminalAcksIdle(path.join(root, 'journals'));
  fs.renameSync(root, archived);
  syncDirectory(history);
  syncDirectory(path.dirname(root));
  return true;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [repository, envFile, sessionFile] = process.argv.slice(2);
  async function archiveBeforeRelease() {
    assert.equal(process.argv.length, 5);
    verifyProtectedErpTarget(repository, envFile, protectedQaSelectorEnvironment(process.env));
    await archiveDetachedErpEpoch(repository, sessionFile, {envFile});
  }
  archiveBeforeRelease().catch(error => { console.error(error.message.split('\n')[0]); process.exitCode = 1; });
}
