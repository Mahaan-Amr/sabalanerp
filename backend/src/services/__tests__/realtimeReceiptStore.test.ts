import assert from 'node:assert/strict';
import test, { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealtimeReceiptStore } from '../realtimeReceiptStore';

const build = 'erp_test01', challenge = 'a'.repeat(64), id = 'b'.repeat(32);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const key = hash(challenge);
const sign = (label: string) => createHmac('sha256', challenge).update(label + ':' + id + ':' + build).digest('hex');

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'receipt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const slot = join(root, hash(build));
  fs.mkdirSync(slot, { mode: 0o700 });
  const store = new RealtimeReceiptStore(build, root, 1);
  assert.deepEqual(fs.readdirSync(slot), []);
  return { root, slot, store };
}

test('a completed proof survives peer loss and process restart until exact edge ACK', t => {
  const { root, slot, store } = fixture(t);
  assert.ok(store.reserve(challenge, id));
  assert.equal(store.lookup(key), undefined);
  const proof = store.complete(challenge);
  assert.equal(proof, sign('ended'));
  const child = execFileSync(process.execPath, ['--import', 'tsx', '-e',
    'const {RealtimeReceiptStore}=require("../realtimeReceiptStore.ts");' +
    'process.stdout.write(new RealtimeReceiptStore(process.argv[1],process.argv[2]).lookup(process.argv[3]))',
    build, root, key], { cwd: __dirname });
  assert.equal(child.toString(), proof);
  const data = fs.readFileSync(join(slot, fs.readdirSync(slot)[0]), 'utf8');
  for (const secret of [challenge, id, sign('ack')]) assert.ok(!data.includes(secret));
  assert.equal(store.acknowledge(key, proof), false);
  assert.equal(store.lookup(key), proof);
  assert.ok(store.acknowledge(key, sign('ack')));
  assert.ok(store.acknowledge(key, sign('ack')));
  assert.equal(new RealtimeReceiptStore(build, root).lookup(key), undefined);
});

test('capacity includes live reservations and durable unacknowledged proofs', t => {
  const { root, store } = fixture(t);
  const next = 'c'.repeat(64);
  assert.ok(store.reserve(challenge, id));
  assert.equal(store.reserve(next, id), false);
  assert.equal(store.acknowledge(key, sign('ack')), false);
  assert.throws(() => new RealtimeReceiptStore(build, root).complete(challenge));
  store.complete(challenge);
  const restarted = new RealtimeReceiptStore(build, root, 1);
  assert.equal(restarted.reserve(next, id), false);
  assert.ok(restarted.acknowledge(key, sign('ack')));
  assert.ok(restarted.reserve(next, id));
});

test('readiness verifies private writable storage without startup writes and refuses interrupted or corrupt state', t => {
  const { root, slot, store } = fixture(t);
  assert.throws(() => new RealtimeReceiptStore('../invalid', root));
  assert.equal(new RealtimeReceiptStore('erp_other', root).ready(), false);
  assert.equal(store.ready(), true);
  assert.deepEqual(fs.readdirSync(slot), []);
  assert.equal(store.reserve('invalid', id), false);
  assert.equal(store.reserve(challenge, 'invalid'), false);
  assert.ok(store.reserve(challenge, id));
  const proof = store.complete(challenge);
  assert.equal(store.ready(), true);
  const file = join(slot, fs.readdirSync(slot)[0]);
  const data = fs.readFileSync(file, 'utf8');
  if (process.platform !== 'win32') {
    fs.chmodSync(file, 0o644);
    assert.equal(store.ready(), false);
    fs.chmodSync(file, 0o600);
    fs.chmodSync(slot, 0o755);
    assert.equal(store.ready(), false);
    fs.chmodSync(slot, 0o700);
  }
  fs.writeFileSync(file + '.pending', '{');
  assert.equal(store.ready(), false);
  assert.throws(() => store.reserve('d'.repeat(64), id));
  fs.unlinkSync(file + '.pending');
  fs.writeFileSync(file, data.replace(proof, 'f'.repeat(64)));
  const restarted = new RealtimeReceiptStore(build, root);
  assert.equal(restarted.ready(), false);
  assert.throws(() => restarted.lookup(key));
  assert.throws(() => restarted.acknowledge(key, sign('ack')));
});
