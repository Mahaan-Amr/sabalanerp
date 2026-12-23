import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import * as crypto from '../../backend/src/services/recoveryCrypto.ts';
import { inventory, superviseWorker } from '../../deploy/scripts/independent-role-inventory.cjs';

const releaseId = 'deployment-01';
const id = 'deploy-' + releaseId;
const sidecar = '/srv/sabalanerp-recovery/checkpoints/' + releaseId + '/' + id + '.sabrec.json';
const sourceDatabase = { name: 'erp', oid: '123', systemIdentifier: '234' };
const roles = ['sabalan_allocation_controller', 'sabalan_application_runtime'].map((name, i) =>
  ({ name, login: Boolean(i), connectionLimit: -1, validUntil: null }));
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

async function fixture(t, changes = {}, options = {}) {
  const root = fs.mkdtempSync(join(tmpdir(), 'inventory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = { scratch: join(root, 'out'), key: join(root, 'key'), archive: join(root, 'archive'), metadata: join(root, 'metadata') };
  fs.mkdirSync(files.scratch);
  fs.mkdirSync(join(root, 'database'));
  fs.mkdirSync(join(root, 'recovery-coordination'));
  fs.writeFileSync(files.key, privateKey, { mode: 0o400 });
  const path = options.dormant ? 'recovery-coordination/deployment-protected-dormant-acl.json' : 'database/protected-role-acls.json';
  const acl = JSON.stringify({ version: 1, sourceDatabase: 'erp', control: 'owner', roles,
    objects: [{ kind: 'DATABASE', name: '', owner: 'owner', grants: [] }], ...changes });
  fs.writeFileSync(join(root, path), acl);
  const sha256 = createHash('sha256').update(acl).digest('hex');
  const manifest = { packageType: 'COMPLETE', components: [{ path, size: Buffer.byteLength(acl), sha256 }] };
  if (!options.omitCatalog) {
    const path = 'recovery-coordination/deployment-protected-catalog-source.json';
    const data = JSON.stringify({ format: 'sabalan-protected-catalog-source/v1', deploymentId: id,
      database: sourceDatabase, migrationName: '20261117150000_test', receiptSha256: 'a'.repeat(64), physicalColumns: null,
      ...options.catalog });
    fs.writeFileSync(join(root, path), data);
    manifest.components.push({ path, size: Buffer.byteLength(data),
      sha256: options.badDigest ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex') });
  }
  fs.writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  const tar = join(root, 'archive.tgz');
  execFileSync('tar', ['-czf', tar, '-C', root, './manifest.json', ...manifest.components.map(c => './' + c.path)]);
  await crypto.encryptRecoveryArchiveForRecipients(tar, files.archive,
    ['a', 'b'].map(keyId => ({ keyId, publicKeyPem: publicKey })));
  const checksum = await crypto.sha256File(files.archive);
  const size = fs.statSync(files.archive).size;
  const metadata = { id, releaseId, deploymentId: id, remoteVerified: true, sourceDatabase, size, checksum, manifest,
    remotePath: '/app/deployment-remote/' + releaseId + '/' + id + '.sabrec' };
  fs.writeFileSync(files.metadata, JSON.stringify(metadata));
  return { files, checksum, size, sha256, metadata };
}

test('requires a verified encrypted catalog for this deployment and source database', async t => {
  for (const options of [{ omitCatalog: true }, { badDigest: true }, { catalog: { deploymentId: 'other' } },
    { database: { name: 'other' } }, { database: { oid: '888' } }, { database: { systemIdentifier: '789' } }]) {
    const { files, checksum, metadata } = await fixture(t, {}, options);
    metadata.sourceDatabase = { ...sourceDatabase, ...options.database };
    fs.writeFileSync(files.metadata, JSON.stringify(metadata));
    await assert.rejects(inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata)));
    assert.deepEqual(fs.readdirSync(files.scratch), []);
  }
});

test('authenticated COMPLETE archive yields only source, role attributes and checkpoint bindings', async t => {
  const { files, checksum, size, sha256 } = await fixture(t);
  await inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata));
  assert.deepEqual(fs.readdirSync(files.scratch), ['role-inventory.json']);
  const output = join(files.scratch, 'role-inventory.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(output)), { checkpointId: id, ciphertextSha256: checksum,
    ciphertextSize: size, snapshotSha256: sha256, sourceDatabase, owner: 'owner', roles });
  if (process.platform !== 'win32') assert.equal(fs.statSync(output).mode & 0o777, 0o400);
});

test('dormant ACL permits only the known principals without login', async t => {
  const dormant = roles.map(role => ({ ...role, login: false }));
  const { files, checksum, sha256 } = await fixture(t, { roles: dormant }, { dormant: true });
  await inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata));
  const output = JSON.parse(fs.readFileSync(join(files.scratch, 'role-inventory.json')));
  assert.deepEqual(output.roles, dormant);
  assert.equal(output.snapshotSha256, sha256);
  for (const invalid of [roles, [dormant[0], dormant[0]], [...dormant, { ...dormant[0], name: 'other' }]]) {
    const bad = await fixture(t, { roles: invalid }, { dormant: true });
    await assert.rejects(inventory(sidecar, bad.checksum, bad.files, crypto, await crypto.sha256File(bad.files.metadata)));
    assert.deepEqual(fs.readdirSync(bad.files.scratch), []);
  }
});

test('refuses unsafe owners, unexpected role attributes, duplicate principals and mismatched database owners', async t => {
  for (const changes of [{ control: 'owner"' }, { roles: [{ ...roles[0], password: 'secret' }, roles[1]] },
    { roles: [roles[0], roles[0]] }, { objects: [{ kind: 'DATABASE', owner: 'other' }] }]) {
    const { checksum, files } = await fixture(t, changes);
    await assert.rejects(inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata)));
    assert.deepEqual(fs.readdirSync(files.scratch), []);
  }
});

test('host CLI refuses an untrusted source without disclosing arguments', () => {
  assert.throws(() => execFileSync(process.execPath, ['deploy/scripts/independent-role-inventory.cjs',
    '/untrusted', 'sensitive', 'latest', 'key', 'scratch'], { stdio: 'pipe' }),
  error => error.status === 1 && !error.stdout.length && error.stderr.toString().trim() === 'INDEPENDENT_ROLE_INVENTORY_REJECTED INPUT');
});

test('rejects repointed, mispinned and mismatched sidecars and preserves prior output', async t => {
  const { files, checksum, metadata } = await fixture(t);
  await assert.rejects(inventory(sidecar.replace('deploy-', 'other-'), checksum, files, crypto, await crypto.sha256File(files.metadata)));
  await assert.rejects(inventory(sidecar, '0'.repeat(64), files, crypto, await crypto.sha256File(files.metadata)));
  assert.deepEqual(fs.readdirSync(files.scratch), []);
  const prior = join(files.scratch, 'role-inventory.json');
  fs.writeFileSync(prior, 'keep');
  await assert.rejects(inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata)));
  assert.equal(fs.readFileSync(prior, 'utf8'), 'keep');
  const other = await fixture(t);
  metadata.manifest.components[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(other.files.metadata, JSON.stringify({ ...other.metadata, manifest: metadata.manifest }));
  await assert.rejects(inventory(sidecar, other.checksum, other.files, crypto, await crypto.sha256File(other.files.metadata)));
  assert.deepEqual(fs.readdirSync(other.files.scratch), []);
});

test('never overwrites or cleans preexisting plaintext paths', async t => {
  const { files, checksum } = await fixture(t);
  const prior = join(files.scratch, 'authenticated.tgz');
  fs.writeFileSync(prior, 'keep');
  await assert.rejects(inventory(sidecar, checksum, files, crypto, await crypto.sha256File(files.metadata)));
  assert.equal(fs.readFileSync(prior, 'utf8'), 'keep');
});

test('even a matching ciphertext pin cannot authorize an invalid GCM tag', async t => {
  const { files, metadata } = await fixture(t);
  const bytes = fs.readFileSync(files.archive);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(files.archive, bytes);
  metadata.checksum = await crypto.sha256File(files.archive);
  fs.writeFileSync(files.metadata, JSON.stringify(metadata));
  await assert.rejects(inventory(sidecar, metadata.checksum, files, crypto, await crypto.sha256File(files.metadata)), { code: 'RECOVERY_DECRYPTION_FAILED' });
  assert.deepEqual(fs.readdirSync(files.scratch), []);
});

test('rejects a sidecar changed after the independent host identity check', async t => {
  const { files, checksum, metadata } = await fixture(t);
  const observed = await crypto.sha256File(files.metadata);
  metadata.sourceMachineUuidSha256 = 'f'.repeat(64);
  fs.writeFileSync(files.metadata, JSON.stringify(metadata));
  await assert.rejects(inventory(sidecar, checksum, files, crypto, observed));
  assert.deepEqual(fs.readdirSync(files.scratch), []);
});

test('client disconnect holds custody of the worker and plaintext until removal succeeds', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'orphan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'private');
  fs.mkdirSync(directory);
  const plaintext = join(directory, 'authenticated.tgz');
  fs.writeFileSync(plaintext, 'partial');
  const id = 'a'.repeat(64);
  const events = [];
  let running = true;
  const docker = ([command, ...args]) => {
    events.push(command);
    if (command === 'create') return id + '\n';
    if (command === 'start') throw new Error('disconnected');
    assert.deepEqual([command, ...args], ['rm', id]);
    if (running) throw new Error('still running');
    return id + '\n';
  };
  assert.throws(() => superviseWorker(docker, [], () => {
    assert.equal(fs.readFileSync(plaintext, 'utf8'), 'partial');
    events.push('hold');
    running = false;
  }, directory), /INDEPENDENT_ROLE_INVENTORY_REJECTED/);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.deepEqual(events, ['create', 'start', 'rm', 'hold', 'rm']);
});
