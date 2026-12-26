import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import express from 'express';
import { HttpRequestLifecycle } from '../httpRequestLifecycle';
import { registerRuntimeProbes } from '../erpApiAdmission';

for (const path of ['/api/health', '/api/ready']) {
  test(path + ' remains in HTTP drain after disconnect until its read settles', async () => {
    const lifecycle = new HttpRequestLifecycle(() => false, async () => assert.fail('business ownership'));
    const app = express();
    app.disable('x-powered-by');
    app.use(lifecycle.middleware);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let started = false;
    registerRuntimeProbes(app, 'erp-api', () => true, async () => {
      started = true;
      await pending;
    });
    lifecycle.install(app);

    // Dispatch directly through Express with no listener or network connection.
    const response = Object.assign(new EventEmitter(), { json: () => {} });
    app({ method: 'GET', url: path + '?probe=1', headers: {} } as express.Request,
      response as express.Response);
    assert.ok(started);
    response.emit('close');
    await lifecycle.waitForWriteDrain(0);
    await assert.rejects(lifecycle.waitForDrain(0), /HTTP_REQUEST_DRAIN_TIMEOUT/);
    finish();
    await lifecycle.waitForDrain(1000);
  });
}

for (const path of ['/api/health', '/api/ready']) {
  test(path + ' rechecks admission after middleware and after the database read', async () => {
    for (const closeBeforeRead of [true, false]) {
      const app = express();
      app.disable('x-powered-by');
      let open = true;
      let reads = 0;
      app.use((_req, _res, next) => {
        if (closeBeforeRead) open = false;
        next();
      });
      registerRuntimeProbes(app, 'erp-api', () => open, async () => {
        reads++;
        open = false;
      });
      const response = Object.assign(new EventEmitter(), { statusCode: 200, json: () => {} });
      app({ method: 'GET', url: path, headers: {} } as express.Request, response as express.Response);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(response.statusCode, 503);
      assert.equal(reads, closeBeforeRead ? 0 : 1);
    }
  });
}
