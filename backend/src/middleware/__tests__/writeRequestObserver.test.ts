import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { observeWriteRequests, reportWriteRequestFailure } from '../writeRequestObserver';

test('observes lock and connection failures with fixed route names and no request payload', async () => {
  const records: unknown[] = [];
  const app = express();
  app.use(observeWriteRequests('f'.repeat(40), record => records.push(record)));
  const router = express.Router();
  router.post('/:customerId', (req, res) => {
    if (req.query.lock) reportWriteRequestFailure(res, { code: 'P2010', meta: { code: '55P03' }, message: 'private detail' });
    else reportWriteRequestFailure(res, { code: 'P2024' });
    res.status(503).end();
  });
  app.use('/api/crm', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const lock = await fetch(origin + '/api/crm/private-id?lock=private-query', { method: 'POST' });
    const pool = await fetch(origin + '/api/crm/private-id', { method: 'POST' });
    assert.match(lock.headers.get('X-Write-Request-Id') || '', /^[a-f0-9-]{36}$/);
    assert.equal(pool.status, 503);
    assert.equal(records.length, 2);
    const serialized = JSON.stringify(records);
    assert.match(serialized, /"outcome":"lock_timeout","code":"55P03"/);
    assert.match(serialized, /"outcome":"pool_timeout","code":"P2024"/);
    assert.match(serialized, /"group":"crm","route":"\/:customerId"/);
    assert.doesNotMatch(serialized, /private/);
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }
});
