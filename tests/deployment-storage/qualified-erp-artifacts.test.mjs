import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readQualifiedBundle, sendQualifiedArchives } from '../../deploy/scripts/qualified-erp-artifacts.mjs';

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
  assert.deepEqual((await readQualifiedBundle(directory, pin)).raw, manifest);
  await fs.appendFile(file('release.json'), '\n');
  await assert.rejects(readQualifiedBundle(directory, pin), /QUALIFIED_MANIFEST_CHANGED/);
});
