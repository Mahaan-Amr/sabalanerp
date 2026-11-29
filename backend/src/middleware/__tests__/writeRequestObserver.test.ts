import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { observeInteractiveWrite, observeWriteRequests, reportWriteRequestFailure } from '../writeRequestObserver';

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

test('observes admission timeout, transaction expiry, and commit after a lost response separately', async () => {
  const requests: unknown[] = [];
  const late: unknown[] = [];
  const app = express();
  app.use(observeWriteRequests('local', record => requests.push(record), record => late.push(record)));
  const timeout = { code: 'P2028' };
  let cancelAfterEntry!: () => void;
  let completeWork!: () => void;
  const entered = new Promise<void>(resolve => { cancelAfterEntry = resolve; });
  const held = new Promise<void>(resolve => { completeWork = resolve; });
  let markLate!: () => void;
  const lateDone = new Promise<void>(resolve => { markLate = resolve; });
  app.post('/api/accounting/:scenario', async (req, res) => {
    const scenario = req.params.scenario;
    try {
      await observeInteractiveWrite(async callback => {
        if (scenario === 'admission') throw timeout;
        return callback({} as never);
      }, async () => {
        if (scenario === 'work') throw timeout;
        res.on('close', completeWork);
        cancelAfterEntry();
        await held;
      });
      res.end();
    } catch (error) {
      reportWriteRequestFailure(res, error);
      res.status(503).end();
    } finally {
      if (scenario === 'lost') markLate();
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/accounting/`;
  try {
    await fetch(endpoint + 'admission', { method: 'POST' });
    await fetch(endpoint + 'work', { method: 'POST' });
    const controller = new AbortController();
    const request = fetch(endpoint + 'lost', { method: 'POST', signal: controller.signal });
    await entered;
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
    await lateDone;

    const outcomes = requests as { outcome: string; transactions?: { outcome: string }[] }[];
    assert.equal(outcomes[0].outcome, 'transaction_admission_timeout');
    assert.equal(outcomes[0].transactions?.[0].outcome, 'not_started');
    assert.equal(outcomes[1].outcome, 'transaction_expired');
    assert.equal(outcomes[1].transactions?.[0].outcome, 'rolled_back');
    assert.equal(outcomes[2].outcome, 'client_abort');
    assert.equal((late[0] as { transaction: { outcome: string } }).transaction.outcome, 'committed');
  } finally {
    completeWork();
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }
});
