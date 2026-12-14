import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('the Linux host CLI requires the actual inherited ownership lock and records capacity', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-storage-cli-'));
  try {
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\ncase "$*" in "ps -aq"|"image ls -q --no-trunc") exit 0;; *) exit 99;; esac\n', { mode: 0o700 });
    const cli = fileURLToPath(new URL('../../deploy/scripts/storage-preflight.mjs', import.meta.url));
    const script = path.join(root, 'run.sh');
    fs.writeFileSync(script, 'set -eu\nexec 9>"$TEST_ROOT/lock"\nflock -n 9\nnode "$TEST_CLI" --mode apply --project sabalanerp --lock-file "$TEST_LOCK" --lock-fd 9 --storage-root "$TEST_ROOT" --required-bytes 1 --checkpoint-root "$TEST_ROOT/checkpoints" --audit "$TEST_ROOT/audit.jsonl"\n');
    fs.mkdirSync(path.join(root, 'checkpoints'));
    fs.writeFileSync(path.join(root, 'wrong-lock'), '');
    const invoke = lock => spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_ROOT: root, TEST_CLI: cli, TEST_LOCK: lock } });
    const rejected = invoke(path.join(root, 'wrong-lock'));
    assert.notEqual(rejected.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'audit.jsonl')), false);
    const accepted = invoke(path.join(root, 'lock'));
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'audit.jsonl'), 'utf8')).event, 'CAPACITY_CHECK');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the inherited transfer plan refuses a shortfall before staging and forecast stays read-only', {
  skip: process.platform === 'win32' || process.getuid?.() !== 0,
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sabalan-storage-transfer-'));
  try {
    for (const dir of ['.deploy-state', 'postgres', 'uploads', 'recovery', 'checkpoints', 'independent', 'bin']) fs.mkdirSync(path.join(root, dir));
    const lock = path.join(root, '.deploy-state', 'deployment.lock');
    const audit = path.join(root, 'audit.jsonl');
    const candidate = path.join(root, '.deploy-state', 'candidate');
    const planFile = path.join(root, 'plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      format: 'sabalan-storage-transfer/v1', directory: candidate,
      archiveBytes: 10 ** 15, installArchiveBytes: 10 ** 15, uncompressedBytes: 10 ** 15,
    }), { mode: 0o400 });
    const bin = path.join(root, 'bin');
    fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\ncase "$*" in "ps -aq"|"image ls -q --no-trunc") exit 0;; *) exit 99;; esac\n', { mode: 0o700 });
    const cli = fileURLToPath(new URL('../../deploy/scripts/storage-preflight.mjs', import.meta.url));
    const run = (mode, stage, planArgs) => spawnSync('/bin/sh', [
      '-c', 'exec 8<"$TEST_PLAN"; exec 9>"$TEST_LOCK"; flock -n 9; exec node "$@"',
      'storage-test', cli, '--mode', mode, '--stage', stage, '--project', 'sabalanerp', '--lock-file', lock,
      '--lock-fd', '9', '--storage-root', root, '--required-bytes', '0', '--checkpoint-root', path.join(root, 'checkpoints'),
      '--checkpoint-root', path.join(root, 'independent'), '--audit', audit, '--repository-root', root, '--report-root', root, '--recovery-root', path.join(root, 'recovery'),
      '--postgres-root', path.join(root, 'postgres'), '--source-root', path.join(root, 'uploads'), ...planArgs,
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_PLAN: planFile, TEST_LOCK: lock } });
    const refused = run('apply', 'transfer', ['--transfer-plan', '/proc/self/fd/8']);
    assert.equal(refused.status, 1, refused.stderr);
    const shortage = JSON.parse(refused.stderr);
    assert.equal(shortage.code, 'STORAGE_CAPACITY_INSUFFICIENT');
    assert.equal(shortage.capacity[0].phase, 'install');
    assert.equal(shortage.capacity[0].requiredBytes, 4000001073741824);
    assert.ok(shortage.capacity[0].shortfallBytes > 0);
    assert.equal(fs.existsSync(candidate), false);
    const originalAudit = fs.readFileSync(audit, 'utf8');
    assert.equal(JSON.parse(originalAudit).sufficient, false);

    const warning = run('forecast', 'forecast', ['--forecast-image-bytes', '1000000000000000']);
    assert.equal(warning.status, 0, warning.stderr);
    assert.equal(JSON.parse(warning.stdout).warning, 'STORAGE_NEXT_RELEASE_CAPACITY');
    assert.equal(fs.readFileSync(audit, 'utf8'), originalAudit);
    assert.equal(fs.existsSync(candidate), false);

    const archivePath = '/app/storage/recovery/packages/deploy-v1.sabrec';
    fs.writeFileSync(path.join(root, 'checkpoints', 'deploy-v1.sabrec.json'), JSON.stringify({
      id: 'deploy-v1', releaseId: 'v1', createdAt: '2026-12-01T10:00:00Z',
      checksum: 'a'.repeat(64), size: 10, archivePath, metadataPath: archivePath + '.json',
    }));
    for (const [phase, args] of [['transfer', ['--transfer-plan', '/proc/self/fd/8']], ['maintenance', []]]) {
      const missing = run('apply', phase, args);
      assert.equal(missing.status, 1, missing.stderr);
      assert.equal(JSON.parse(missing.stderr).code, 'STORAGE_RETAINED_CHECKPOINT_ARCHIVE_MISSING');
      assert.equal(fs.readFileSync(audit, 'utf8'), originalAudit);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
