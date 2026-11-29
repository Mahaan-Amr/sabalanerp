import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./sepidar-opening-credential.mjs', import.meta.url));

test('credential retirement requires the protected host lock before invoking Docker', () => {
  const result = spawnSync(process.execPath, [script, 'retire', process.cwd()], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'SEPIDAR_OPENING_CREDENTIAL_HOST_LOCK_REQUIRED');
  assert.equal(result.stdout, '');
});
