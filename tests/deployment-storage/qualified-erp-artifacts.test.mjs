import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { qualifiedRecoveryDeployment, readQualifiedBundle, sendQualifiedArchives } from '../../deploy/scripts/qualified-erp-artifacts.mjs';
import { maintenanceImageBinding } from '../../backend/scripts/maintenance-image-binding.mjs';

test('a failed two-host preflight sends no archive bytes, and retry uses the same manifest and bytes', async () => {
  const bundle = { backend: 'backend.tar', frontend: 'frontend.tar' };
  const sent = [];
  const transport = {
    admit: async () => { throw new Error('REMOTE_CHECKPOINT_RESERVE'); },
    send: async (role) => sent.push(bundle[role]),
  };
  await assert.rejects(sendQualifiedArchives(transport), /REMOTE_CHECKPOINT_RESERVE/);
  assert.deepEqual(sent, []);

  transport.admit = async () => ['backend', 'frontend'];
  await sendQualifiedArchives(transport);
  transport.admit = async () => ['frontend'];
  await sendQualifiedArchives(transport);
  assert.deepEqual(sent, ['backend.tar', 'frontend.tar', 'frontend.tar']);
});

test('a pinned external bundle refuses missing and changed archive or manifest files before SSH', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qualified-erp-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = name => path.join(directory, name);
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const image = digit => 'sha256:' + digit.repeat(64);
  const id = 'erp_' + 'a'.repeat(32);
  const archive = Buffer.alloc(4096, 9);
  const manifest = Buffer.from(JSON.stringify({
    format: 'sabalan-qualified-erp-artifacts/v1',
    commit: 'a'.repeat(40), tree: 'b'.repeat(40), sourceHash: 'c'.repeat(64), operations: 'd'.repeat(64),
    browserId: id, recoveryPostgres: image('e'), postgresRef: 'postgres@' + image('f'),
    images: Object.fromEntries(['backend', 'frontend'].map((role, n) => [role, {
      archiveGraph: { index: image('1'), platform: image('2'), config: image(String(n + 3)),
        rootfsDiffIds: [image('5')], archiveSha256: sha(archive), archiveBytes: archive.length },
      browser: n ? { id, nativeBuildId: id, manifestSha256: '6'.repeat(64) } : null,
      uncompressedBytes: 8192,
    }])),
  }));
  const pin = sha(manifest);
  await assert.rejects(readQualifiedBundle(directory, pin), /release\.json/);
  await fs.writeFile(file('release.json'), manifest);
  await fs.writeFile(file('backend.tar'), archive);
  await assert.rejects(readQualifiedBundle(directory, pin), /frontend\.tar/);
  await fs.writeFile(file('frontend.tar'), Buffer.alloc(archive.length, 8));
  await assert.rejects(readQualifiedBundle(directory, pin), /QUALIFIED_ARCHIVE_CHANGED/);
  await fs.writeFile(file('frontend.tar'), archive);
  const verified = await readQualifiedBundle(directory, pin);
  assert.deepEqual(verified.raw, manifest);
  assert.deepEqual(verified.value, JSON.parse(manifest));

  const value = JSON.parse(manifest);
  const planPin = 'f'.repeat(64);
  const plan = {
    format: 'sabalan-maintenance-image-selection/v2', applicationCommit: value.commit,
    applicationTree: value.tree, applicationSourceHash: value.sourceHash, inquirySourceCommit: null,
    imageStore: 'classic', uploadPolicy: 'no-malware-scan', target: { composeFile: 'docker-compose.prod.yml', qaPlanSha256: null },
    images: Object.fromEntries(Object.entries(value.images).map(([role, { archiveGraph, browser }]) =>
      [role, { image: archiveGraph.config, archiveGraph, browser }])),
  };
  const session = {
    deploymentId: 'deploy-actual', targetCommit: value.commit, controlImage: plan.images.backend.image,
    maintenanceImages: maintenanceImageBinding(plan, planPin),
  };
  assert.notEqual(pin, planPin);
  assert.deepEqual(qualifiedRecoveryDeployment(session, value), { deploymentId: session.deploymentId, planSha256: planPin });
  assert.throws(() => qualifiedRecoveryDeployment(session, { ...value, commit: 'e'.repeat(40) }), /QUALIFIED_RECOVERY_COMMIT_CHANGED/);

  const qaTarget = { composeFile: 'docker-compose.rehearsal.yml', qaPlanSha256: '7'.repeat(64) };
  const qaSession = { ...session, maintenanceImages: maintenanceImageBinding({ ...plan, target: qaTarget }, planPin) };
  assert.deepEqual(qualifiedRecoveryDeployment(qaSession, value, qaTarget), {
    deploymentId: qaSession.deploymentId, planSha256: planPin,
  });
  assert.throws(() => qualifiedRecoveryDeployment(qaSession, value), /QUALIFIED_RECOVERY_TARGET_CHANGED/);
  assert.throws(() => qualifiedRecoveryDeployment(session, value, qaTarget), /QUALIFIED_RECOVERY_TARGET_CHANGED/);
  assert.throws(() => qualifiedRecoveryDeployment(qaSession, value, {
    ...qaTarget, qaPlanSha256: '8'.repeat(64),
  }), /QUALIFIED_RECOVERY_TARGET_CHANGED/);
  const changedArchive = structuredClone(value);
  changedArchive.images.backend.archiveGraph.archiveSha256 = 'f'.repeat(64);
  assert.throws(() => qualifiedRecoveryDeployment(session, changedArchive), /QUALIFIED_RECOVERY_ARCHIVE_CHANGED/);

  await fs.appendFile(file('release.json'), '\n');
  await assert.rejects(readQualifiedBundle(directory, pin), /QUALIFIED_MANIFEST_CHANGED/);
});

test('external backend builder accepts credential-free Debian mirror locations', async () => {
  const {debianBuildMirrorArgs} = await import('../../deploy/scripts/qualified-erp-artifacts.mjs');
  assert.deepEqual(debianBuildMirrorArgs({}), []);
  assert.deepEqual(debianBuildMirrorArgs({SABALAN_BUILD_DEBIAN_MIRROR:'https://mirror.example/debian'}), [
    '--build-arg','DEBIAN_MIRROR=https://mirror.example/debian',
  ]);
  assert.throws(() => debianBuildMirrorArgs({SABALAN_BUILD_DEBIAN_MIRROR:'https://user:secret@example/debian'}));
});
