import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import express from 'express';
import { HttpRequestLifecycle } from '../httpRequestLifecycle';
import { BackgroundJobGroup } from '../backgroundJobLifecycle';
import { drainPrivateRuntime, launchPrivateRuntime } from '../../privateRuntimeEntry';

test('the executable refuses production before importing the application pool or activating a role', () => {
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, require.resolve('../../privateRuntimeEntry'),
    'http', '1', 'first'], { encoding: 'utf8', timeout: 5000,
    env: { ...process.env, NODE_ENV: 'production', BACKEND_RUNTIME_ROLE: 'serving', SMS_IR_ENVIRONMENT: 'production' } });
  assert.equal(child.status, 1, child.stderr);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr.trim(), 'PRIVATE_RUNTIME_HELD');
});

test('neither a serving nor a worker process can launch from role and database flags alone', async () => {
  const saved = process.env;
  try {
    for (const purpose of ['http', 'jobs'] as const) {
      process.env = { NODE_ENV: 'test', SMS_IR_ENVIRONMENT: 'sandbox', HR_HIRING_SMS_ADAPTER: 'memory',
        BACKEND_RUNTIME_ROLE: purpose === 'http' ? 'serving' : 'control',
        DATABASE_URL: 'postgresql://localhost/qa_application_native_' + '1'.repeat(32) };
      await assert.rejects(launchPrivateRuntime([purpose, '1', 'first']), /PRIVATE_RUNTIME_OWNER_UNPROVEN/);
    }
    process.env.BACKEND_ONLINE_SCOPE_FILE = '/run/sabalan-online/missing.json';
    process.env.BACKEND_ONLINE_SCOPE_SHA256 = 'f'.repeat(64);
    await assert.rejects(launchPrivateRuntime(['jobs', '1', 'first']), /ONLINE_RUNTIME_SCOPE_UNPROVEN/);
  } finally { process.env = saved; }
});

test('only an exact scope-bound drain waits out the final worker effect', async () => {
  const sha = 'a'.repeat(64);
  const group = new BackgroundJobGroup(work => work());
  let finish!: () => void;
  let effects = 0;
  const last = new Promise<void>(resolve => { finish = resolve; });
  group.start({ name: 'delivery', intervalMs: 60_000, run: async () => { await last; effects++; } });
  const drain = () => group.stop(1000);
  for (const wire of ['', 'DRAIN ' + 'b'.repeat(64) + '\n', 'DRAIN ' + sha + '\nDRAIN ' + sha + '\n']) {
    await assert.rejects(drainPrivateRuntime(Readable.from([Buffer.from(wire)]), sha, drain), /CONTROL_LOST/);
  }
  let drained = false;
  const input = Readable.from([Buffer.from('DRA'), Buffer.from('IN ' + sha + '\n')]);
  const done = drainPrivateRuntime(input, sha, drain).then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  assert.throws(() => group.start({ name: 'extra', intervalMs: 5, run: async () => {} }), /STOPPING/);
  finish();
  await done;
  assert.equal(effects, 1);
});

test('a finished blue response still holds drain while green handles requests', async () => {
  const slots = await Promise.all(['blue', 'green'].map(async name => {
    const app = express();
    const lifecycle = new HttpRequestLifecycle();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    app.use(lifecycle.middleware);
    app.get('/', async (_req, res) => {
      res.end(name);
      if (name === 'blue') await pending;
    });
    lifecycle.install(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return { server, lifecycle, finish, url: `http://127.0.0.1:${address.port}/` };
  }));
  const [blue, green] = slots;
  const sha = 'a'.repeat(64);
  try {
    assert.equal(await (await fetch(blue.url)).text(), 'blue');
    let drained = false;
    const drain = drainPrivateRuntime(Readable.from([Buffer.from('DRAIN ' + sha + '\n')]), sha,
      () => blue.lifecycle.waitForDrain(3000)).then(() => { drained = true; });
    assert.equal(await (await fetch(green.url)).text(), 'green');
    assert.equal(drained, false);
    blue.finish();
    await drain;
    assert.equal(await (await fetch(green.url)).text(), 'green');
  } finally {
    await Promise.all(slots.map(({ server, finish }) => {
      finish();
      return new Promise<void>(resolve => server.close(() => resolve()));
    }));
  }
});
