import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { BrowserRoutingPublicationLock, BrowserRoutingStore } from '../../deploy/scripts/browser-routing-store.mjs';
import { transitionIngress } from '../../deploy/scripts/erp-edge-transition.mjs';
import { sha } from '../../deploy/scripts/qualified-erp-artifacts.mjs';

if (!process.argv[2]) test('protected ingress reconciles interruption before opening and after terminal success', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async () => {
  const repository = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ingress-transition-'));
  const directory = path.join(repository, '.deploy-state/erp-blue-green/publications');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = fs.openSync(path.join(repository, '.deploy-state/deployment.lock'), 'wx+', 0o600);
  try {
    assert.equal(spawnSync('flock', ['-nx', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status, 0);
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), repository], {
      stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', fd], encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr || child.stdout);
  } finally {
    fs.closeSync(fd);
    fs.rmSync(repository, { recursive: true, force: true });
  }
});

async function drive(repository) {
  const directory = path.join(repository, '.deploy-state/erp-blue-green');
  const reports = path.join(repository, 'reports');
  fs.mkdirSync(reports, { mode: 0o700 });
  const sessionFile = path.join(reports, 'active-deployment-session.json');
  const ad = path.join(directory, 'adopted.json');
  const det = path.join(directory, 'protected-detach.json');
  const planSha256 = 'f'.repeat(64);
  let deploymentId = 'deploy-adoption';
  let ingress = { id: 'a'.repeat(64), owner: deploymentId, route: 'direct' };
  const act = mode => transitionIngress(mode, repository, sessionFile, () => ingress, () => {});
  const phase = phase => fs.writeFileSync(sessionFile, JSON.stringify({
    deploymentId, phase, maintenanceImages: { planSha256 },
  }), { mode: 0o600 });
  const terminal = (phase, plan = planSha256) => {
    let previousHash = null;
    const records = [
      { phase: 'PREFLIGHT', event: 'deployment-prepared', details: { maintenanceImages: { planSha256: plan } } },
      { phase: 'GATES_PASSED', event: 'phase-transition' },
      { phase: 'TRAFFIC_OPENED', event: 'phase-transition' },
      { phase, event: 'deployment-finished' },
    ].map((entry, index) => {
      const row = { ...entry, deploymentId, sequence: index + 1, previousHash };
      previousHash = sha(JSON.stringify(row));
      return JSON.stringify({ ...row, hash: previousHash });
    });
    fs.writeFileSync(path.join(reports, deploymentId + '.journal.jsonl'), records.join('\n') + '\n', { mode: 0o600 });
    fs.rmSync(sessionFile, { force: true });
  };
  phase('GATES_PASSED');
  await act('begin-adopt');
  ingress = { ...ingress, id: 'b'.repeat(64), route: 'edge' };
  assert.equal(await act('reconcile'), 'ADOPTION_PENDING');
  assert.equal(fs.existsSync(ad), false);
  await assert.rejects(act('abort'), /ERP_EDGE_PROTECTED_ABORT_INGRESS_UNPROVEN/);
  ingress = { ...ingress, id: 'c'.repeat(64), route: 'direct' };
  await act('abort');
  assert.equal(await act('reconcile'), 'NONE');
  assert.equal(fs.existsSync(ad), false);
  assert.ok(fs.existsSync(path.join(repository, '.deploy-state/erp-blue-green-abandoned-' + deploymentId)));

  fs.mkdirSync(path.join(directory, 'publications'), {recursive: true, mode: 0o700});
  deploymentId = 'deploy-adoption-retry';
  ingress = { ...ingress, owner: deploymentId };
  phase('GATES_PASSED');
  await act('begin-adopt');
  ingress = { ...ingress, id: 'd'.repeat(64), route: 'edge' };
  const lockFile = path.join(directory, 'publication.lock');
  const fd = fs.openSync(lockFile, 'wx+', 0o600);
  let publication;
  try {
    assert.equal(spawnSync('flock', ['-nx', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status, 0);
    const stat = fs.fstatSync(fd, { bigint: true });
    const publicationLock = new BrowserRoutingPublicationLock({ file: lockFile, descriptor: fd,
      identity: { device: String(stat.dev), inode: String(stat.ino), ownerUid: 0 } });
    const store = new BrowserRoutingStore({ directory: path.join(directory, 'publications'), publicationLock,
      assertReleaseOwnership: () => publicationLock.assertOwned() });
    const manifestSha256 = 'e'.repeat(64);
    publication = await store.bootstrapErpFrontend({
      id: 'erp_bootstrap', application: 'erp', slotId: 'frontend_blue', image: 'sha256:' + 'f'.repeat(64),
      manifestSha256, actionIds: [], assets: [], retiredAt: null, supportUntil: null,
    }, { slotId: 'backend_single', image: 'sha256:' + '1'.repeat(64), manifestSha256 });
  } finally { fs.closeSync(fd); }
  fs.writeFileSync(path.join(directory, 'adoption-candidate-' + deploymentId + '.json'), JSON.stringify({
    format: 'sabalan-erp-edge-adoption/v1', publicationSha256: publication.publicationSha256,
  }), { mode: 0o400 });
  await act('ready');
  phase('TRAFFIC_OPENED');
  ingress = { ...ingress, owner: null };
  assert.equal(await act('reconcile'), 'POSSIBLY_OPEN');
  await assert.rejects(act('abort'), /ERP_EDGE_PROTECTED_ABORT_INGRESS_UNPROVEN/);
  assert.equal(fs.existsSync(ad), false);
  terminal('COMPLETED', '3'.repeat(64));
  await assert.rejects(act('reconcile'));
  assert.equal(fs.existsSync(ad), false);
  terminal('COMPLETED');
  assert.equal(await act('reconcile'), 'NONE');
  assert.equal(JSON.parse(fs.readFileSync(ad)).publicationSha256, publication.publicationSha256);

  deploymentId = 'deploy-fallback-aborted';
  ingress = { ...ingress, owner: deploymentId };
  phase('SERVICES_DRAINED');
  await act('begin-detach');
  ingress = { ...ingress, id: 'a'.repeat(64), route: 'direct' };
  phase('MUTATION_STARTED');
  assert.equal(await act('reconcile'), 'DETACH_PENDING');
  await assert.rejects(act('abort'), /ERP_EDGE_PROTECTED_ABORT_INGRESS_UNPROVEN/);
  ingress = { ...ingress, id: 'b'.repeat(64), route: 'edge' };
  phase('ROLLBACK_STARTED');
  await act('abort');
  assert.equal(fs.existsSync(det), false);

  deploymentId = 'deploy-fallback-completed';
  ingress = { ...ingress, owner: deploymentId };
  phase('SERVICES_DRAINED');
  await act('begin-detach');
  ingress = { ...ingress, id: 'c'.repeat(64), route: 'direct' };
  phase('GATES_PASSED');
  await act('ready');
  terminal('COMPLETED');
  await assert.rejects(act('reconcile'));
  assert.equal(fs.existsSync(det), false);
  ingress = { ...ingress, owner: null };
  assert.equal(await act('reconcile'), 'NONE');
  assert.equal(JSON.parse(fs.readFileSync(det)).publicationSha256, publication.publicationSha256);
  assert.equal(await act('reconcile'), 'NONE');
}

if (process.argv[2]) await drive(process.argv[2]);
