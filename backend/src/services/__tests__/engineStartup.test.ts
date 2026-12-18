import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRuntime, resolveRuntimeRole } from '../runtimeStartup';

test('the Engine probe cannot enter standalone startup even through an untyped caller', async () => {
  assert.throws(() => resolveRuntimeRole('engine-probe'), /BACKEND_RUNTIME_ROLE_INVALID/);
  const forbidden = () => assert.fail('entered application startup');
  await assert.rejects(startRuntime('engine-probe' as never, {
    assertControlOwnership: forbidden, initializeRecovery: forbidden,
    startWorkers: forbidden, verifyCutover: forbidden, listen: forbidden,
  }), /BACKEND_RUNTIME_ROLE_INVALID/);
});

import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeEngineStartup } from '../engineStartup';

const forward = `BEGIN owner-outage-and-vendor-coverage both-storage-hosts signed-package-chain
29.2.1-runtime-and-immutable-release no-foreign-workloads native-serving-and-recovery
pg-and-control-plane-independent reverse-compatibility observer-readiness NATIVE_FENCE_INTENT
independent-fence inhibit-workers-and-auto-restarts drain-writers assert-native-closed
fresh-encrypted-checkpoint local-decrypt-and-readiness independent-full-readback-manifest-archive-sidecars
mask-units-and-package-hooks stop-engine-and-socket cold-state-independent-recovery both-storage-hosts
reverify-six-and-roundtrip FORWARD_INTENT PACKAGE_STARTED PACKAGE_PID PACKAGE_EXIT
PACKAGES_FORWARD_VERIFIED`.split(/\s+/);

function fixture(phases = forward, change: (line: string) => string = line => line) {
  const root = mkdtempSync(join(tmpdir(), 'engine-startup-'));
  const file = join(root, 'engine.active');
  const bytes = phases.map((phase, index) => {
    const reverse = index >= forward.length;
    const digest = (reverse ? 'e' : 'd').repeat(64);
    const details = phase === 'PACKAGE_STARTED' ? { version: reverse ? '29.2.1' : '29.10.2', sha256: digest }
      : phase === 'PACKAGE_PID' ? { pid: 1234 }
      : phase === 'PACKAGE_EXIT' ? { status: 0 }
      : /^[a-z0-9]/.test(phase) ? { sha256: digest } : {};
    return change(JSON.stringify({ operation: 'op1', phase, ns: 123, ...details })
      .replace(/:/g, ': ').replace(/,/g, ', ').replace('"ns": 123', '"ns": 1780000000000000001'));
  }).join('\n') + '\n';
  writeFileSync(file, bytes, { mode: 0o600 });
  const fd = openSync(file, 'r');
  const pin = {
    operation: 'op1', release: 'r1', commit: 'a'.repeat(40), image: 'sha256:' + 'b'.repeat(64),
    engine: '29.10.2' as const, nativeClaim: 'c'.repeat(64),
    journal: createHash('sha256').update(bytes).digest('hex'),
  };
  return { pin, fd, file, close() { closeSync(fd); rmSync(root, { recursive: true }); } };
}

test('the isolated forward probe confirms only its pinned identity and never advertises readiness', t => {
  const { pin, fd, close } = fixture();
  t.after(close);
  assert.deepEqual(probeEngineStartup(pin, fd, () => ({ ...pin })), {
    operation: 'op1', engine: '29.10.2', ready: false,
  });
});

const blocked = /ENGINE_STARTUP_AUTHORITY_UNPROVEN/;
test('missing, ambiguous or stale authority cannot be repaired by a matching environment', t => {
  const { pin, fd, close } = fixture();
  t.after(close);
  assert.throws(() => probeEngineStartup(pin, fd, undefined as never), blocked);
  for (const key of Object.keys(pin)) {
    const partial = { ...pin, [key]: undefined };
    assert.throws(() => probeEngineStartup(partial, fd, () => partial), blocked, key);
    assert.throws(() => probeEngineStartup(pin, fd, () => partial), blocked, key);
  }
  for (const change of [{ engine: 'other' }, { operation: 'op1\n' }, { image: 'latest' },
    { commit: 'abc' }, { release: '../' }, { nativeClaim: '' }, { role: 'standalone' }]) {
    const changed = { ...pin, ...change } as typeof pin;
    assert.throws(() => probeEngineStartup(changed, fd, () => changed), blocked);
  }
  let live = true;
  assert.throws(() => probeEngineStartup(pin, fd, () => {
    if (!live) throw new Error('sensitive failure');
    live = false;
    return pin;
  }), blocked);
});

test('only the current operation and its exact forward or restored reverse boundary can be observed', t => {
  const reverse = [...forward, 'TARGET_FAILED', 'drain-writers', 'assert-native-closed',
    'mask-units-and-package-hooks', 'stop-engine-and-socket', 'checkpoint-still-valid-and-no-later-writes',
    'verify-cold-state-and-original-release', 'both-storage-hosts',
    'reverify-six-and-installed-target-reverse', 'REVERSE_INTENT',
    'PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_REVERSE_VERIFIED',
    'restore-compatible-cold-state-and-configuration'];
  const { pin, fd, close, file } = fixture(reverse);
  t.after(close);
  const old = { ...pin, engine: '29.2.1' as const };
  assert.equal(probeEngineStartup(old, fd, () => old).ready, false);
  for (const change of [
    (line: string) => line.replace('"version": "29.10.2"', '"version": "29.2.1"'),
    (line: string) => line.replace('"version": "29.2.1"', '"version": "29.10.2"'),
    (line: string) => line.includes('PACKAGE_STARTED') ? line.replace('e'.repeat(64), 'd'.repeat(64)) : line,
    (line: string) => line.replace('"pid": 1234', '"pid": 0'),
    (line: string) => line.replace('"status": 0', '"status": 1'),
  ]) {
    const invalid = fixture(reverse, change);
    t.after(invalid.close);
    const expected = { ...old, journal: invalid.pin.journal };
    assert.throws(() => probeEngineStartup(expected, invalid.fd, () => expected), blocked);
  }
  assert.throws(() => probeEngineStartup(pin, fd, () => pin), blocked);
  const wrong = { ...old, operation: 'other' };
  assert.throws(() => probeEngineStartup(wrong, fd, () => wrong), blocked);
  writeFileSync(file, 'changed');
  assert.throws(() => probeEngineStartup(old, fd, () => old), blocked);
  for (const phases of [['FORWARD_INTENT'], ['BEGIN'], ['BEGIN', 'FORWARD_INTENT'],
    forward.slice(0, -4), forward.slice(0, -1), [...reverse.slice(0, -5), reverse[reverse.length - 1]],
    [...reverse, 'CONTROLLED_RECOVERY'], forward.filter(phase => phase !== 'assert-native-closed'),
    ['BEGIN', 'REOPEN_INTENT', 'FORWARD_INTENT'], reverse.slice(0, -1)]) {
    const marker = fixture(phases);
    t.after(marker.close);
    for (const engine of [pin.engine, old.engine]) {
      const expected = { ...marker.pin, engine };
      assert.throws(() => probeEngineStartup(expected, marker.fd, () => expected), blocked);
    }
  }
});
