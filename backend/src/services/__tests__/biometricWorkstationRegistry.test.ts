import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addWorkstation, prepareAddition, readRegistry } from '../biometricWorkstationRegistry';
import { BiometricWorkstationGateway, BiometricWorkstationNotRegisteredError } from '../biometricWorkstationGateway';
import { assertBiometricCommandSignature } from '../biometricSigning';

const secret = (n: number) => Buffer.alloc(32, n).toString('base64');
const config = (n: number) => ({
  commandSecretBase64: secret(n), activeTransportKeyId: 'v1', transportKeysBase64: { v1: secret(n + 1) },
});
const base = { PC02: config(1) };
const input = JSON.stringify({ PC03: config(3) });
const fixture = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workstations-')));

test('one running gateway picks up an addition for health and dispatch without changing existing identities', async t => {
  const dir = fixture();
  const before = process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR;
  t.after(() => {
    if (before === undefined) delete process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR;
    else process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR = dir;
  const db: any = { biometricConnectorChallenge: { create: async () => ({}) } };
  const gateway = new BiometricWorkstationGateway(db, base);
  const health = (workstationId: string) => gateway.issueHealth({ workstationId, actorId: 'acct' });
  const old = () => health('PC02').then(command => assertBiometricCommandSignature(command, Buffer.alloc(32, 1)));
  await old();
  await assert.rejects(health('PC03'), BiometricWorkstationNotRegisteredError);
  prepareAddition(dir, base, 'PC03', input);
  assert.deepEqual(fs.readdirSync(dir), []);
  addWorkstation(dir, base, 'PC03', input);
  assertBiometricCommandSignature(await health('PC03'), Buffer.alloc(32, 3));
  const command = await gateway.issueVerification({ workstationId: 'PC03', actorId: 'acct', sessionId: 's',
    driverId: 'd', waybillIntegrityHash: 'a'.repeat(64), expectedTemplate: Buffer.from('synthetic') });
  assertBiometricCommandSignature(command, Buffer.alloc(32, 3));
  await old();
  delete process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR;
  await assert.rejects(health('PC03'), BiometricWorkstationNotRegisteredError);
  process.env.BIOMETRIC_WORKSTATION_REGISTRY_DIR = dir;
  fs.writeFileSync(path.join(dir, 'workstations.json'), '{');
  await assert.rejects(health('PC03'), /فهرست ایستگاه/);
  await old();
});

test('rejects conflicting identities, bad exports, key reuse and concurrent writers without replacing records', t => {
  const dir = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  addWorkstation(dir, base, 'PC03', input);
  for (const bad of [{ PC02: config(5) }, { pc03: config(5) }, { PC04: config(3) }, { PC04: config(2) },
    { PC04: config(5), PC05: config(7) }, { PC04: { ...config(5), commandSecretBase64: secret(6) } },
    { PC04: { ...config(5), commandSecretBase64: 'bad' } }, { PC04: { ...config(5), activeTransportKeyId: 'missing' } }]) {
    assert.throws(() => addWorkstation(dir, base, Object.keys(bad)[0], JSON.stringify(bad)));
  }
  assert.throws(() => addWorkstation(dir, base, 'PC05', JSON.stringify({ PC04: config(5) })));
  const repeated = JSON.stringify({ PC04: config(5) }).slice(1, -1);
  assert.throws(() => addWorkstation(dir, base, 'PC04', '{' + repeated + ',' + repeated + '}'));
  fs.mkdirSync(path.join(dir, '.register'));
  assert.throws(() => addWorkstation(dir, base, 'PC04', JSON.stringify({ PC04: config(5) })));
  assert.deepEqual(readRegistry(dir, base), { PC03: config(3) });
  fs.rmdirSync(path.join(dir, '.register'));
  addWorkstation(dir, base, 'PC04', JSON.stringify({ PC04: config(5) }));
  assert.deepEqual(readRegistry(dir, base), { PC03: config(3), PC04: config(5) });
});
