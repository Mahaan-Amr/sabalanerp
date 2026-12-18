
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { maintenanceImageBinding } from '../../backend/scripts/maintenance-image-binding.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const image = value => 'sha256:' + sha(value);
const roles = ['backend', 'frontend'];
const cli = fileURLToPath(new URL('../../deploy/scripts/storage-preflight.mjs', import.meta.url));

for (const native of [true, false]) test(native ? 'native manager rechecks every removal against armed fleet and independent inventory' : 'canonical preflight retires only journal-proved qualified artifacts and completes interrupted retirement', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.homedir(), '.sabalan-qualified-retention-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  for (const dir of ['.deploy-state', 'bin', 'checkpoints', 'independent', 'report']) fs.mkdirSync(file(dir), { mode: 0o700 });
  const put = (absolute, bytes, mode = 0o400) => fs.writeFileSync(absolute, bytes, { mode });
  const images = [];
  const deployment = (release, outcome = 'COMPLETED', previousAbort = false) => {
    const browserId = 'erp_' + release.repeat(32);
    const archive = Buffer.alloc(4096, release.charCodeAt(0));
    const operations = { commit: release.repeat(40), tree: 'f'.repeat(40), files: {} };
    const value = {
      format: 'sabalan-qualified-erp-artifacts/v1',
      commit: operations.commit, tree: operations.tree, sourceHash: 'e'.repeat(64),
      operations: sha(JSON.stringify(operations)), browserId, recoveryPostgres: image('postgres'),
      postgresRef: 'postgres@' + image('postgres reference'),
      images: Object.fromEntries(roles.map(role => [role, {
        archiveGraph: {
          index: image(release + role + ' index'), platform: image(release + role + ' platform'),
          config: image(release + role), rootfsDiffIds: [image(role)],
          archiveSha256: sha(archive), archiveBytes: archive.length,
        },
        browser: role === 'backend' ? null : { id: browserId, nativeBuildId: browserId, manifestSha256: '6'.repeat(64) },
        uncompressedBytes: 8192,
      }])),
    };
    const raw = JSON.stringify(value);
    const directory = file('.deploy-state/qualified-erp-' + sha(raw));
    fs.mkdirSync(directory, { mode: 0o700 });
    put(path.join(directory, 'release.json'), raw);
    const plan = {
      format: 'sabalan-maintenance-image-selection/v2', applicationCommit: value.commit,
      applicationTree: value.tree, applicationSourceHash: value.sourceHash, inquirySourceCommit: null,
      imageStore: 'classic', operations, uploadPolicy: 'no-malware-scan',
      target: { composeFile: 'docker-compose.prod.yml', qaPlanSha256: null }, images: {},
    };
    for (const role of roles) {
      const archiveFile = path.join(directory, role + '.tar');
      put(archiveFile, archive);
      const { archiveGraph, browser } = value.images[role];
      const id = archiveGraph.config;
      plan.images[role] = { image: id, archiveFile, archiveGraph, browser };
      images.push({
        Id: id, Os: 'linux', Architecture: 'amd64', RootFS: { Type: 'layers', Layers: archiveGraph.rootfsDiffIds },
        RepoTags: ['sabalanerp-' + role + ':qualified-' + browserId], RepoDigests: [], Created: '2026-01-01T00:00:00Z',
        Config: { Labels: { 'io.sabalan.performance.source-commit': value.commit, 'io.sabalan.performance.source-hash': value.sourceHash,
          ...(role === 'frontend' ? { 'io.sabalan.browser.build-id': browserId } : {
            'io.sabalan.release.application-topology': 'erp-only', 'io.sabalan.release.upload-policy': 'no-malware-scan',
          }) } },
      });
    }
    const planRaw = Buffer.from(JSON.stringify(plan));
    put(path.join(directory, 'maintenance-images.json'), planRaw);
    const binding = maintenanceImageBinding(plan, sha(planRaw));
    const attempt = (suffix, result, hour, cancelled = false) => {
      const deploymentId = 'deploy-test-' + release + suffix;
      put(file('report/maintenance-images-' + deploymentId + '.json'), JSON.stringify({
        format: 'sabalan-maintenance-image-record/v1', binding, planRawBase64: planRaw.toString('base64'),
      }), 0o600);
      let previousHash = null;
      const steps = [['PREFLIGHT', 'deployment-prepared', { maintenanceImages: binding }]];
      if (result !== 'ABORTED' && result !== 'RECOVERY_REQUIRED') {
        steps.push(['GATES_PASSED', 'phase-transition'], ['TRAFFIC_OPENED', 'phase-transition']);
      }
      steps.push([result, cancelled ? 'preflight-cancelled-before-database-lease' : 'deployment-finished']);
      const entries = steps.map(([phase, event, details], index) => {
        const unsigned = {
          sequence: index + 1, at: '2026-01-0' + (release.charCodeAt(0) - 96) + 'T' + hour + ':00:00Z',
          deploymentId, phase, event, previousHash, ...(details ? { details } : {}),
        };
        previousHash = sha(JSON.stringify(unsigned));
        return JSON.stringify({ ...unsigned, hash: previousHash });
      });
      const journal = file('report/' + deploymentId + '.journal.jsonl');
      put(journal, entries.join('\n') + '\n', 0o600);
      return journal;
    };
    if (previousAbort) {
      attempt('-cancelled', 'ABORTED', '00', true);
      attempt('-aborted', 'ABORTED', '01');
    }
    attempt('', outcome, '02');
    return { directory, plan, attempt };
  };
  const old = deployment('a');
  const held = deployment('b');
  const previous = deployment('c');
  const serving = deployment('d', 'COMPLETED_WITH_NOTIFICATION_FAILURE', true);
  const aborted = deployment('e', 'ABORTED');
  const containers = roles.map(role => ({
    Id: sha(role), Image: serving.plan.images[role].image,
    Config: { Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': role } },
    State: { Status: 'running', Health: { Status: 'healthy' } },
  }));
  put(file('containers.json'), JSON.stringify(containers));
  images.find(row => row.Id === old.plan.images.frontend.image).RepoTags.push('foreign/app:hold');
  const scanner = { Id: 'sha256:' + sha('partially labelled legacy scanner'), RepoTags: ['sabalanerp-clamav:retained'],
    Config: { Labels: { 'com.docker.compose.project': 'sabalanerp' } }, Created: '2026-01-01T00:00:00Z' };
  images.push(scanner);
  put(file('images.json'), JSON.stringify(images), 0o600);
  put(file('hold.json'), JSON.stringify({ image: held.plan.images.backend.image }));
  put(file('bin/docker'), '#!/bin/sh\nexec "$TEST_NODE" "$TEST_ROOT/fake-docker.mjs" "$@"\n', 0o700);
  put(file('fake-docker.mjs'), `
import fs from 'node:fs';
import path from 'node:path';
const file = name => path.join(process.env.TEST_ROOT, name);
const args = process.argv.slice(2);
const containers = JSON.parse(fs.readFileSync(file('containers.json')));
const images = JSON.parse(fs.readFileSync(file('images.json')));
if (['ps -aq', 'ps -aq --no-trunc'].includes(args.join(' '))) console.log(containers.map(row => row.Id).concat(process.env.TEST_MISSING || []).join('\\n'));
else if (args[0] === 'inspect') console.log(JSON.stringify(containers));
else if (args[1] === 'ls') console.log(images.map(row => row.Id).join('\\n'));
else if (args[1] === 'inspect') console.log(JSON.stringify(images.filter(row => args.includes(row.Id))));
else if (args[1] === 'rm' && args[2] === '--no-prune' && args.length === 4) {
  const index = images.findIndex(row => row.RepoTags.includes(args[3]));
  if (index < 0 || images[index].RepoTags.length !== 1) process.exit(91);
  images.splice(index, 1);
  fs.writeFileSync(file('images.json'), JSON.stringify(images));
  console.log('Untagged: ' + args[3]);
  if (process.env.TEST_INTERRUPT === args[3]) process.exit(88);
} else process.exit(99);
`);
  const run = (interrupt, stage = []) => spawnSync('/bin/sh', [
    '-c', 'exec 9>"$TEST_ROOT/.deploy-state/deployment.lock"; flock -n 9; exec "$TEST_NODE" "$@"',
    'qualified-storage-test', cli, '--mode', 'apply', '--project', 'sabalanerp', '--lock-file',
    file('.deploy-state/deployment.lock'), '--lock-fd', '9', '--storage-root', root,
    '--required-bytes', '0', '--checkpoint-root', file('checkpoints'), '--audit', file('report/storage-audit.jsonl'),
    '--repository-root', root, '--journal-root', file('report'), '--document', file('hold.json'),
    '--qualified-retention', 'production', ...stage,
  ], { encoding: 'utf8', env: { ...process.env, PATH: file('bin') + ':' + process.env.PATH,
    TEST_ROOT: root, TEST_NODE: process.execPath, TEST_INTERRUPT: interrupt ? 'sabalanerp-backend:qualified-erp_' + 'a'.repeat(32) : '' } });
  if (native) {
    const { dockerStorageAdapter, executeStorageCleanup } = await import('../../scripts/deployment-storage.mjs');
    const original = process.env;
    process.env = { ...original, PATH: file('bin'), TEST_ROOT: root, TEST_NODE: process.execPath };
    t.after(() => { process.env = original; });
    for (const role of ['nginx', 'postgres', 'clamav', 'inquiry']) {
      const running = role === 'nginx';
      containers.push({ Id: sha(role), Image: image(role),
        Config: { Labels: { 'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': role } },
        State: { Status: running ? 'running' : 'exited', Running: running, Pid: running ? 100 : 0 } });
      images.push({ Id: image(role), RepoTags: [], Config: { Labels: {} } });
    }
    fs.writeFileSync(file('containers.json'), JSON.stringify(containers));
    fs.writeFileSync(file('images.json'), JSON.stringify(images));
    const roots = [file('checkpoints'), file('independent')];
    const rollbackReleaseSet = { backend: previous.plan.images.backend.image, frontend: previous.plan.images.frontend.image,
      nginx: image('nginx'), postgres: image('postgres') };
    for (const day of ['10', '11']) {
      const id = 'deploy-' + day, archive = id + '.sabrec';
      const archivePath = '/app/storage/recovery/packages/' + archive;
      const metadata = { id, releaseId: day, createdAt: '2026-11-' + day + 'T00:00:00Z',
        checksum: sha(day), size: 2, manifest: { packageType:'COMPLETE' }, rollbackReleaseSet,
        localVerified:true, remoteVerified:true, restoreVerified:true, archivePath, metadataPath:archivePath + '.json',
        remotePath:'/app/deployment-remote/' + day + '/' + archive };
      const canonicalMetadata = { ...metadata };
      delete canonicalMetadata.metadataPath;
      const canonical = value => value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
      metadata.canonicalMetadata = canonicalMetadata;
      metadata.canonicalMetadataSha256 = sha(JSON.stringify(canonical(canonicalMetadata)));
      fs.mkdirSync(path.join(roots[1], day));
      for (const directory of [roots[0], path.join(roots[1], day)]) {
        put(path.join(directory, archive), day);
        put(path.join(directory, archive + '.json'), JSON.stringify(metadata));
      }
    }
    const arm = [sha('arm'), ...containers.slice(0, 3).map(row => row.Image), ...Object.values(rollbackReleaseSet)].join(' ');
    let authority = arm;
    let corrupt = false;
    let newHold = false;
    const remoteArchive = path.join(roots[1], '11', 'deploy-11.sabrec');
    const adapter = dockerStorageAdapter({
      project: 'sabalanerp', storageRoot: root, checkpointRoots: roots, documents: [file('hold.json')],
      journalRoots: [file('report')], qualifiedRepository: root, manageRetries: true, scannerCoordination: root,
      protectedImages: [], assertLock: async () => {}, nativeAuthority: () => {
        if (corrupt && fs.readdirSync(old.directory).some(name => name.includes('-image-') && name.endsWith('-intent.json'))) {
          fs.writeFileSync(remoteArchive, '00');
        }
        if (newHold && fs.readdirSync(old.directory).some(name => name.includes('-archive-') && name.endsWith('-intent.json'))) {
          fs.writeFileSync(file('hold.json'), JSON.stringify({ image: held.plan.images.backend.image,
            incident: old.plan.images.backend.image }));
        }
        return authority;
      },
    });
    fs.writeFileSync(file('hold.json'), JSON.stringify({ image: old.plan.images.backend.archiveGraph.platform }));
    const heldByPlatform = await adapter.snapshot();
    assert.ok(!heldByPlatform.qualified.eligible.some(row => row.selection.image === old.plan.images.backend.image));
    fs.writeFileSync(file('hold.json'), JSON.stringify({ image: held.plan.images.backend.image }));
    const first = await adapter.snapshot();
    assert.deepEqual(new Set(first.protectedContainers), new Set(containers.map(row => row.Id)));
    for (const id of [...containers.map(row => row.Image), ...Object.values(rollbackReleaseSet)]) {
      assert.ok(first.protectedImages.includes(id));
    }
    authority = 'f'.repeat(64) + arm.slice(64);
    await assert.rejects(adapter.snapshot(), /AUTHORITY_CHANGED/);
    authority = arm;
    process.env.TEST_MISSING = sha('missing-inspection');
    await assert.rejects(adapter.snapshot(), /INVENTORY_INCOMPLETE/);
    delete process.env.TEST_MISSING;
    const replaced = structuredClone(containers);
    replaced[3].Id = sha('replaced-postgres');
    fs.writeFileSync(file('containers.json'), JSON.stringify(replaced));
    await assert.rejects(adapter.snapshot(), /FLEET_CHANGED/);
    replaced[3].Image = image('nginx');
    fs.writeFileSync(file('containers.json'), JSON.stringify(replaced));
    await assert.rejects(adapter.snapshot(), /FLEET_UNPROVEN/);
    fs.writeFileSync(file('containers.json'), JSON.stringify(containers));
    corrupt = true;
    await assert.rejects(executeStorageCleanup(adapter, { qualifiedOnly: true }), /CHECKPOINT_IDENTITY_CHANGED/);
    assert.ok(JSON.parse(fs.readFileSync(file('images.json'))).some(row => row.Id === old.plan.images.backend.image));
    assert.ok(fs.existsSync(old.plan.images.backend.archiveFile));
    corrupt = false;
    fs.writeFileSync(remoteArchive, '11');
    const remoteMetadata = fs.readFileSync(remoteArchive + '.json');
    fs.writeFileSync(remoteArchive + '.json', JSON.stringify({ ...JSON.parse(remoteMetadata),
      rollbackReleaseSet: { ...rollbackReleaseSet, backend: image('other') } }));
    await assert.rejects(executeStorageCleanup(adapter, { qualifiedOnly: true }), /ROLLBACK_UNPROVEN/);
    fs.writeFileSync(remoteArchive + '.json', remoteMetadata);
    newHold = true;
    await assert.rejects(executeStorageCleanup(adapter, { qualifiedOnly: true }), /REFERENCES_CHANGED/);
    assert.ok(fs.existsSync(old.plan.images.backend.archiveFile));
    newHold = false;
    fs.writeFileSync(file('hold.json'), JSON.stringify({ image: held.plan.images.backend.image }));
    const report = await executeStorageCleanup(adapter, { qualifiedOnly: true });
    assert.ok(report.qualified.removed.some(item => item.kind === 'archive'));
    assert.equal(fs.existsSync(old.plan.images.backend.archiveFile), false);
    return;
  }
  const unresolved = serving.attempt('-unresolved', 'RECOVERY_REQUIRED', '03');
  const blocked = run(false);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.ok(fs.existsSync(old.plan.images.backend.archiveFile));
  assert.ok(JSON.parse(blocked.stdout).qualified.held.some(row => row.reason === 'recent-successful-release-history-ambiguous'));
  fs.unlinkSync(unresolved);
  const interrupted = run(true, ['--stage', 'retire', '--checkpoint-root', file('independent')]);
  assert.equal(interrupted.status, 1, interrupted.stdout + interrupted.stderr);
  const retry = run(false);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(fs.existsSync(old.plan.images.backend.archiveFile), false);
  assert.equal(fs.existsSync(old.plan.images.frontend.archiveFile), true);
  assert.equal(fs.existsSync(held.plan.images.backend.archiveFile), true);
  assert.equal(fs.existsSync(held.plan.images.frontend.archiveFile), false);
  for (const release of [previous, serving, aborted]) {
    for (const role of roles) assert.ok(fs.existsSync(release.plan.images[role].archiveFile));
  }
  const remaining = JSON.parse(fs.readFileSync(file('images.json'))).map(row => row.Id);
  assert.ok(!remaining.includes(old.plan.images.backend.image));
  assert.ok(remaining.includes(old.plan.images.frontend.image));
  assert.ok(remaining.includes(held.plan.images.backend.image));
  assert.ok(remaining.includes(scanner.Id));
  assert.ok(JSON.parse(retry.stdout).scannerResidues.images.some(row => row.id === scanner.Id));
  const evidence = fs.readdirSync(old.directory).filter(name => name.includes('retirement'));
  const completion = evidence.find(name => name.includes('backend-image') && name.endsWith('-complete.json'));
  assert.ok(completion);
  const completed = JSON.parse(fs.readFileSync(path.join(old.directory, completion)));
  assert.equal(completed.artifact.image, old.plan.images.backend.image);
  assert.deepEqual(completed.observation, { absent: true, reconciled: true });
  assert.ok(fs.existsSync(path.join(old.directory, 'maintenance-images.json')));
});
