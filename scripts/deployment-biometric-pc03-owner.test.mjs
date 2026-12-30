import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { configurationImports, configurationRunner } from '../deploy/scripts/prebuilt-release-plan.mjs';

test('verified configuration pack includes the PC03 comparison without the legacy writer', () => {
  const files = new Set([configurationRunner]);
  for (const file of files) {
    const bytes = readFileSync(new URL('../' + file, import.meta.url));
    for (const dependency of configurationImports(file, bytes, true)) files.add(dependency);
  }
  assert.ok(files.has('deploy/scripts/biometric-pc03.mjs'));
  assert.ok(!files.has('scripts/deployment-biometric-configuration.mjs'));
});

test('private input consumes one bounded installer frame and clears it even on rejection', async () => {
  const { consumePc03Frame } = await import('../deploy/scripts/biometric-pc03.mjs');
  const bytes = Buffer.from('{"sample":"private"}');
  let seen = false;
  assert.equal(consumePc03Frame(bytes, text => {
    seen = text === '{"sample":"private"}';
    return text;
  }), undefined);
  assert.ok(seen && bytes.every(byte => byte === 0));
  for (const invalid of [Buffer.alloc(0), Buffer.alloc(4097, 42), Buffer.from([255])]) {
    assert.throws(() => consumePc03Frame(invalid, () => {}),
      {message: 'Native PC03 comparison failed.'});
    assert.ok(invalid.every(byte => byte === 0));
  }
  const rejected = Buffer.from('private');
  assert.throws(() => consumePc03Frame(rejected, text => { throw new Error(text); }),
    {message: 'Native PC03 comparison failed.'});
  assert.ok(rejected.every(byte => byte === 0));
});

test('native comparison owner refuses an unbound session before reading private input', async () => {
  const { nativePc03Owner } = await import('../deploy/scripts/biometric-registry-host.mjs');
  await assert.rejects(nativePc03Owner(), {message: 'BIOMETRIC_CONFIGURATION_UNPROVEN'});
});
