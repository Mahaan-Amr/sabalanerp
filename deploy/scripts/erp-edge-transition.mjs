import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BrowserRoutingStore } from './browser-routing-store.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { installPrivate, sha, syncDirectory } from './qualified-erp-artifacts.mjs';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';

const activeName = 'ingress-transition.json';
const present = file => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
const read = file => JSON.parse(readPinnedContent(file, undefined, { privatePlan: true, maximum: 4096 }));
const digest = /^[a-f0-9]{64}$/;
const deploymentId = /^deploy-[A-Za-z0-9_-]{1,160}$/;

function save(file, value) {
  const raw = Buffer.from(JSON.stringify(value) + '\n');
  installPrivate(file, raw, sha(raw));
  syncDirectory(path.dirname(file));
}

const docker = args => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args],
  { encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } });

export function nativeIngress() {
  const id = docker(['ps', '-q', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
    '--filter', 'label=com.docker.compose.service=nginx']).trim();
  assert.match(id, digest, 'ERP_EDGE_PROTECTED_INGRESS_UNPROVEN');
  const [container] = JSON.parse(docker(['inspect', id]));
  assert.equal(container.Id, id);
  assert.equal(container.Config.Labels['com.docker.compose.project'], 'sabalanerp');
  assert.equal(container.Config.Labels['com.docker.compose.service'], 'nginx');
  assert.equal(container.Config.Labels['com.docker.compose.oneoff'], 'False');
  assert.ok(container.State.Running && container.State.Pid > 1
    && fs.readFileSync('/proc/' + container.State.Pid + '/cgroup', 'utf8').includes(id),
    'ERP_EDGE_PROTECTED_INGRESS_INCARNATION_UNPROVEN');
  const exec = args => docker(['exec', id, ...args]);
  const rendered = exec(['nginx', '-T']);
  const edge = /proxy_pass\s+http:\/\/erp-routing-ingress:3199\/?;/.test(rendered);
  const direct = /proxy_pass\s+http:\/\/frontend:3000\/?;/.test(rendered);
  assert.notEqual(edge, direct, 'ERP_EDGE_PROTECTED_INGRESS_UNPROVEN');
  const marker = exec(['sh', '-ec', 'f=/app/recovery-coordination/deployment-maintenance.json; test ! -L "$f"; if test -e "$f"; then cat "$f"; fi']);
  const owner = marker ? JSON.parse(marker).deploymentId : null;
  if (marker) assert.match(owner, deploymentId);
  return { id, route: edge ? 'edge' : 'direct', owner };
}

function sessionIdentity(file) {
  if (!present(file)) return null;
  const session = JSON.parse(readPinnedContent(file, undefined, { maximum: 1024 ** 2 }));
  assert.match(session.deploymentId, deploymentId);
  assert.match(session.maintenanceImages?.planSha256, digest);
  return { deploymentId: session.deploymentId, planSha256: session.maintenanceImages.planSha256, phase: session.phase };
}

export function completion(sessionFile, transition) {
  const file = path.join(path.dirname(sessionFile), transition.deploymentId + '.journal.jsonl');
  const entries = readPinnedContent(file, undefined, { maximum: 32 * 1024 ** 2 }).toString().trimEnd().split('\n').map(line => JSON.parse(line));
  let previousHash = null;
  for (const [index, { hash, ...entry }] of entries.entries()) {
    assert.equal(entry.sequence, index + 1);
    assert.equal(entry.deploymentId, transition.deploymentId);
    assert.equal(entry.previousHash, previousHash);
    assert.equal(sha(JSON.stringify(entry)), hash);
    previousHash = hash;
  }
  assert.equal(entries[0].event, 'deployment-prepared');
  assert.equal(entries[0].details?.maintenanceImages?.planSha256, transition.planSha256);
  const phaseAt = phase => entries.findIndex(entry => entry.event === 'phase-transition' && entry.phase === phase);
  assert.ok(phaseAt('GATES_PASSED') > 0 && phaseAt('TRAFFIC_OPENED') > phaseAt('GATES_PASSED'));
  const terminal = entries.at(-1);
  assert.equal(terminal.event, 'deployment-finished');
  assert.ok(terminal.phase === 'COMPLETED' || terminal.phase === 'COMPLETED_WITH_NOTIFICATION_FAILURE'
    && terminal.details?.originalResult === 'COMPLETED', 'ERP_EDGE_PROTECTED_COMPLETION_UNPROVEN');
  return terminal;
}

function retireAbandonedEdge(root) {
  const service = 'erp-release-edge';
  const id = docker(['ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
    '--filter', 'label=com.docker.compose.service=' + service]).trim();
  if (!id) return;
  assert.match(id, digest, 'ERP_EDGE_ABANDONED_CARRIER_UNPROVEN');
  const inspect = () => {
    const [container] = JSON.parse(docker(['inspect', id]));
    assert.equal(container.Id, id);
    assert.equal(container.Config.Labels['com.docker.compose.project'], 'sabalanerp');
    assert.equal(container.Config.Labels['com.docker.compose.service'], service);
    assert.ok(!container.HostConfig.PublishAllPorts && !Object.keys(container.HostConfig.PortBindings ?? {}).length);
    assert.ok(container.Mounts.some(mount => mount.Type === 'bind'
      && mount.Source === path.join(root, 'publications') && mount.Destination === '/run/sabalan-erp-publications'));
    return container;
  };
  if (inspect().State.Running) docker(['stop', '--time', '30', id]);
  assert.ok(['created', 'exited'].includes(inspect().State.Status), 'ERP_EDGE_ABANDONED_CARRIER_UNPROVEN');
  docker(['rm', id]);
}

export async function transitionIngress(mode, repository, sessionFile, observeIngress = nativeIngress,
  retireAdoptionCarrier = retireAbandonedEdge) {
  const root = path.join(repository, '.deploy-state/erp-blue-green');
  const active = path.join(root, activeName);
  if (mode === 'reconcile' && !present(active)) return 'NONE';
  assertProtectedLock(repository);
  const store = new BrowserRoutingStore({ directory: path.join(root, 'publications') });
  const session = sessionIdentity(sessionFile);
  if (mode === 'begin-adopt' || mode === 'begin-detach') {
    const operation = mode === 'begin-adopt' ? 'adopt' : 'detach';
    assert.equal(session?.phase, operation === 'adopt' ? 'GATES_PASSED' : 'SERVICES_DRAINED');
    const ingress = observeIngress();
    assert.equal(ingress.owner, session.deploymentId);
    assert.equal(ingress.route, operation === 'adopt' ? 'direct' : 'edge');
    const predecessor = operation === 'detach' ? (await store.readPublication()).publicationSha256 : null;
    save(active, { operation, deploymentId: session.deploymentId, planSha256: session.planSha256, predecessor });
    return;
  }
  const transition = read(active);
  assert.ok(['adopt', 'detach'].includes(transition.operation));
  assert.match(transition.deploymentId, deploymentId);
  assert.match(transition.planSha256, digest);
  const adopting = transition.operation === 'adopt';
  const before = adopting ? 'direct' : 'edge';
  const after = adopting ? 'edge' : 'direct';
  const ingress = observeIngress();
  const readyFile = path.join(root, 'ingress-ready-' + transition.deploymentId + '.json');
  const receipt = present(readyFile) ? read(readyFile) : null;
  const removeIntent = () => {
    fs.unlinkSync(active);
    syncDirectory(root);
  };
  if (session) {
    assert.equal(session.deploymentId, transition.deploymentId, 'ERP_EDGE_PROTECTED_SESSION_CHANGED');
    assert.equal(session.planSha256, transition.planSha256, 'ERP_EDGE_PROTECTED_SESSION_CHANGED');
    const possiblyOpen = ['TRAFFIC_OPENED', 'RECOVERY_REQUIRED'].includes(session.phase);
    assert.ok(ingress.owner === session.deploymentId || possiblyOpen && ingress.owner === null,
      'ERP_EDGE_PROTECTED_MAINTENANCE_REQUIRED');
    if (adopting) assert.ok(['GATES_PASSED', 'TRAFFIC_OPENED', 'RECOVERY_REQUIRED'].includes(session.phase));
    else assert.equal((await store.readPublication()).publicationSha256, transition.predecessor, 'ERP_EDGE_DETACH_PUBLICATION_CHANGED');
    if (mode === 'abort') {
      assert.ok(!possiblyOpen && ingress.route === before, 'ERP_EDGE_PROTECTED_ABORT_INGRESS_UNPROVEN');
      if (adopting) {
        const abandoned = path.join(path.dirname(root), 'erp-blue-green-abandoned-' + transition.deploymentId);
        assert.ok(!present(abandoned), 'ERP_EDGE_ABANDONED_ATTEMPT_ALREADY_EXISTS');
        retireAdoptionCarrier(root);
        fs.renameSync(root, abandoned);
        syncDirectory(path.dirname(root));
      } else removeIntent();
      return;
    }
    if (mode === 'ready') {
      assert.equal(session.phase, 'GATES_PASSED');
      assert.equal(ingress.route, after);
      const publication = await store.readPublication();
      if (adopting) {
        const candidate = read(path.join(root, 'adoption-candidate-' + transition.deploymentId + '.json'));
        assert.equal(candidate.publicationSha256, publication.publicationSha256);
        assert.equal(publication.generation, 1);
      }
      save(readyFile, { transition, nginxId: ingress.id, publicationSha256: publication.publicationSha256 });
      return;
    }
    assert.equal(mode, 'reconcile');
    if (possiblyOpen) {
      assert.deepEqual(receipt?.transition, transition);
      assert.equal(ingress.route, after);
      assert.equal(receipt.nginxId, ingress.id);
      assert.equal(receipt.publicationSha256, (await store.readPublication()).publicationSha256);
      return 'POSSIBLY_OPEN';
    }
    return adopting ? 'ADOPTION_PENDING' : 'DETACH_PENDING';
  }
  assert.equal(mode, 'reconcile');
  assert.deepEqual(receipt?.transition, transition);
  assert.equal(ingress.owner, null);
  assert.equal(ingress.route, after);
  assert.equal(receipt.nginxId, ingress.id);
  assert.equal(receipt.publicationSha256, (await store.readPublication()).publicationSha256);
  const { hash: journalSha256 } = completion(sessionFile, transition);
  const proof = { deploymentId: transition.deploymentId, publicationSha256: receipt.publicationSha256, journalSha256 };
  if (adopting) {
    const candidate = read(path.join(root, 'adoption-candidate-' + transition.deploymentId + '.json'));
    assert.equal(candidate.publicationSha256, proof.publicationSha256);
    save(path.join(root, 'adopted.json'), { ...candidate, ...proof });
  } else save(path.join(root, 'protected-detach.json'), proof);
  removeIntent();
  return 'NONE';
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [mode, repository, sessionFile] = process.argv.slice(2);
  transitionIngress(mode, repository, sessionFile).then(result => { if (result) console.log(result); })
    .catch(error => { console.error(error.message.split('\n')[0]); process.exitCode = 1; });
}
