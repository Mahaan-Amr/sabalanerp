import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localTestDatabases } from '../../scripts/lib/local-test-databases.cjs';

const name = 'sabalanerp_concurrency_0123456789abcdef';
const identity = { name, oid: '23459', cluster: '1234567890123456789' };
const key = Buffer.alloc(32, 7);
function fixture() {
  const commands = [];
  let row;
  const sql = command => {
    commands.push(command);
    if (command.startsWith('CREATE DATABASE')) {
      row = { ...identity, idle: true };
      return JSON.stringify(identity);
    }
    if (command.includes('COMMENT ON')) {
      row.marker = command.split("'")[3];
      return '1';
    }
    if (command.includes('DROP DATABASE')) {
      row = undefined;
      return '0';
    }
    return row ? JSON.stringify(row) : '';
  };
  return {
    commands, get row() { return row; },
    db: options => localTestDatabases({ sql, key, referenced: () => false, ...options }),
  };
}

test('normal completion removes only the marked database and never forces a disconnect', () => {
  const target = fixture();
  const db = target.db();
  assert.throws(() => db.create('sabalanerp'));
  assert.throws(() => db.create('qa_full_recovery_0123456789abcdef'));
  assert.equal(target.commands.length, 0);
  const cleanup = db.create(name);
  assert.ok(target.row.marker);
  cleanup();
  assert.equal(target.row, undefined);
  assert.doesNotMatch(target.commands.join('\n'), /force|terminate_backend/i);
});

test('interruption requires a day of grace, a dead owner, exact signed identity and an idle, unreferenced target', () => {
  const target = fixture();
  const start = 1800000000000;
  target.db({ now: () => start }).create(name);
  const original = { ...target.row };
  const recover = options => target.db({ now: () => start + 86400001, exited: () => true, ...options }).sweep();
  for (const options of [{ now: () => start + 86399999 }, { exited: () => false },
    { key: Buffer.alloc(32) }, { referenced: () => true }]) {
    assert.deepEqual(recover(options), []);
  }
  for (const mutation of [{ marker: null }, { marker: original.marker + ':hold' }, { oid: '23460' },
    { name: 'sabalanerp' }, { name: 'qa_application_restored_123' }, { cluster: '123' }, { idle: false }]) {
    Object.assign(target.row, original, mutation);
    assert.deepEqual(recover(), []);
  }
  assert.equal(target.commands.filter(command => command.includes('DROP DATABASE')).length, 0);
  Object.assign(target.row, original);
  assert.deepEqual(recover(), [name]);
  assert.equal(target.row, undefined);
  assert.deepEqual(recover(), []);
});

import databases from '../../scripts/lib/local-test-databases.cjs';

test('Docker adapter pins healthy local PostgreSQL and checks stopped container references', () => {
  const calls = [];
  let service = { Project: 'sabalanerp-local', Service: 'postgres', Name: 'sabalanerp-local-postgres-1',
    State: 'running', Health: 'healthy', ID: 'a'.repeat(64) };
  let reference = name;
  function docker(args, input) {
    calls.push(args);
    if (args.includes('ps')) return JSON.stringify(service);
    if (args[0] === 'context') return 'unix:///var/run/docker.sock';
    if (args.includes('ls')) return 'b'.repeat(64);
    if (args.includes('inspect')) return JSON.stringify({ Env: ['DATABASE_URL=' + reference] });
    assert.deepEqual(args.slice(0, 4), ['exec', '-i', service.ID, 'psql']);
    if (input.startsWith('CREATE DATABASE')) return JSON.stringify(identity);
    if (input.includes('COMMENT ON')) return '1';
    if (input.includes('DROP DATABASE')) return '0';
    return '';
  }
  assert.doesNotThrow(() => databases.dockerTestDatabases('.', { key }));
  const db = databases.dockerTestDatabases('.', { docker, key });
  const cleanup = db.create(name);
  assert.throws(cleanup, /references/);
  reference = 'sabalanerp';
  cleanup();
  service.Project = 'sabalanerp';
  assert.throws(() => db.sweep(), /target/);
  assert.ok(calls.some(args => args.includes('-aq')));
  for (const [i, args] of calls.entries()) {
    if (!args.includes('ps')) assert.ok(calls[i - 1].includes('ps'));
  }
});

test('a replaced database between creation and marking never gets a cleanup capability', () => {
  const commands = [];
  const db = localTestDatabases({ key, referenced: () => false, sql(command) {
    commands.push(command);
    if (command.startsWith('CREATE DATABASE')) return JSON.stringify(identity);
    return '0';
  } });
  assert.throws(() => db.create(name), /ownership/);
  assert.equal(commands.some(command => command.includes('DROP DATABASE')), false);
});

test('Partner output streams its source without staging tar files', async () => {
  const { streamSource } = await import('../partner-sales/output/stream-source.mjs');
  const { Readable, Writable } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const calls = [];
  let copied = '';
  await streamSource((program, args) => {
    calls.push([program, args]);
    const child = new EventEmitter();
    child.stdout = Readable.from(['payload']);
    child.stdin = new Writable({ write(bytes, encoding, done) { copied += bytes; done(); } });
    setImmediate(() => child.emit('close', 0));
    return child;
  }, () => calls.push(['preflight']), { root: '.', remote: '/tmp/customer-output-325', compose: ['compose'] });
  assert.equal(copied, 'payload');
  assert.deepEqual(calls.map(([program]) => program), ['preflight', 'tar', 'docker']);
  assert.deepEqual(calls[1][1].slice(0, 2), ['-cf', '-']);
  assert.ok(calls[2][1].includes('-'));
});
