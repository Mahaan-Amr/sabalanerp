import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { retainOfficialReportArtifact } from '../accountingOfficialReportArtifact';

test('repeat export returns the exact frozen bytes and fails closed on missing or altered storage', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-artifact-'));
  let hash: string | null = null;
  let renders = 0;
  const input = { root, snapshotId: 'qa-snapshot', format: 'pdf' as const,
    render: async () => { renders++; return Buffer.from(`PDF generation ${renders}`); },
    recordHash: async (next: string) => { assert.equal(hash, null); hash = next; return next; } };
  try {
    const first = await retainOfficialReportArtifact({ ...input, existingHash: hash });
    const second = await retainOfficialReportArtifact({ ...input, existingHash: hash });
    assert.deepEqual(second, first); assert.equal(renders, 1);
    const file = path.join(root, input.snapshotId, `${hash}.pdf`);
    await fs.writeFile(file, 'altered');
    await assert.rejects(retainOfficialReportArtifact({ ...input, existingHash: hash }), /مطابقت ندارد/);
    await fs.unlink(file);
    await assert.rejects(retainOfficialReportArtifact({ ...input, existingHash: hash }), /بازیابی فایل/);
    assert.equal(renders, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('concurrent exports return the generation whose hash was retained', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-artifact-'));
  let retainedHash: string | null = null;
  let finishFirst!: () => void;
  let firstRendering!: () => void;
  const started = new Promise<void>(resolve => { firstRendering = resolve; });
  const release = new Promise<void>(resolve => { finishFirst = resolve; });
  const input = {
    root, snapshotId: 'concurrent-snapshot', format: 'pdf' as const, existingHash: null,
    recordHash: async (hash: string) => retainedHash ??= hash,
  };
  try {
    const first = retainOfficialReportArtifact({ ...input, render: async () => {
      firstRendering();
      await release;
      return Buffer.from('slow generation');
    } });
    await started;
    const winner = await retainOfficialReportArtifact({ ...input, render: async () => Buffer.from('retained generation') });
    finishFirst();
    assert.deepEqual(await first, winner);
    assert.equal(winner.bytes.toString(), 'retained generation');
    assert.equal(winner.hash, retainedHash);
  } finally {
    finishFirst();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a denied final publication does not retain a hash or return rendered bytes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-artifact-'));
  let access = true;
  let saved = false;
  try {
    await assert.rejects(retainOfficialReportArtifact({
      root, snapshotId: 'authorization-race', format: 'xlsx', existingHash: null,
      render: async () => { access = false; return Buffer.from('sensitive report'); },
      recordHash: async hash => {
        if (!access) throw new Error('permission revoked');
        saved = true;
        return hash;
      },
    }), /permission revoked/);
    assert.equal(saved, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
