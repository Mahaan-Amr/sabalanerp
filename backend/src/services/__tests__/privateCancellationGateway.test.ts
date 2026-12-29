import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let fixtureDirectory: { parent: string; directory: string; previous?: string } | undefined;

test.before(async () => {
  const parent = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(parent, 'sabalan-private-cancellation-'));
  fixtureDirectory = { parent, directory, previous: process.env.RECOVERY_COORDINATION_DIR };
  process.env.RECOVERY_COORDINATION_DIR = directory;
  const recovery = await import('../recoveryRuntime');
  assert.equal(recovery.RECOVERY_COORDINATION_DIR, directory);
  recovery.initializeRecoveryRuntime();
  assert.equal(recovery.getRecoveryRuntimeState().mode, 'NORMAL');
});

// Keep the coordination state available to both tests until the file finishes.
test.after(async () => {
  if (!fixtureDirectory) return;
  const { parent, directory, previous } = fixtureDirectory;
  if (previous === undefined) delete process.env.RECOVERY_COORDINATION_DIR;
  else process.env.RECOVERY_COORDINATION_DIR = previous;
  assert.equal(path.dirname(await fs.realpath(directory)), parent);
  await fs.rm(directory, { recursive: true });
});

const fixture = { phoneNumber: '09000000002', contractNumber: '12345678' };
const receipt = '{"status":1,"data":{"messageId":123456789}}';

test('private cancellation checks jobs ownership on every submission and sends only the pinned fixture', async t => {
  require('../privateRuntimeOwner');
  const owner = require.cache[require.resolve('../privateRuntimeOwner')]!;
  const original = owner.exports;
  t.after(() => { owner.exports = original; delete require.cache[require.resolve('../privateCancellationGateway')]; });
  let admitted = true;
  const purposes: string[] = [];
  owner.exports = { assertPrivateRuntimeOwner(purpose: string) {
    purposes.push(purpose);
    if (!admitted) throw Error('PRIVATE_RUNTIME_OWNER_UNPROVEN');
  } };
  const { privateCancellationGateway: gateway } = require('../privateCancellationGateway') as typeof import('../privateCancellationGateway');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reply = receipt;
  let statusCode = 200;
  const wire = t.mock.method(http, 'request', (options: http.RequestOptions, respond: Function) => {
    assert.equal(options.hostname, '127.0.0.1');
    assert.equal(options.port, 9);
    assert.equal(options.path, '/send/verify');
    assert.equal(options.method, 'POST');
    assert.equal(options.agent, false);
    assert.equal(options.headers?.['x-api-key'], 'qa-private-local-only');
    return Object.assign(new EventEmitter(), { destroy() {}, end(raw: string) {
      if (!reply) return;
      assert.deepEqual(JSON.parse(raw), { mobile: '09000000002', templateId: 774074,
        parameters: [{ name: 'ContractNumber', value: '12345678' }] });
      respond(Object.assign(Readable.from([Buffer.from(reply)]), {
        statusCode, complete: true, headers: { 'content-type': 'application/json' },
      }));
    } });
  });
  assert.deepEqual(await gateway.sendContractCancellationMessage(fixture), { success: true, messageId: 123456789 });
  admitted = false;
  await assert.rejects(gateway.sendContractCancellationMessage(fixture), /OWNER_UNPROVEN/);
  assert.deepEqual(purposes, ['jobs', 'jobs']);
  admitted = true;
  await assert.rejects(gateway.sendContractCancellationMessage({ ...fixture, phoneNumber: '09000000003' }));
  await assert.rejects(gateway.sendContractCancellationMessage({ ...fixture, contractNumber: 'arbitrary' }));
  assert.equal(wire.mock.callCount(), 1);
  const responses: Array<[number, string]> = [
    [307, receipt], [500, receipt], [200, receipt.slice(0, -1)], [200, receipt.replace('123456789', '0')],
    [200, receipt.replace('{', '{"status":0,')], [200, ' '.repeat(1025) + receipt],
  ];
  for ([statusCode, reply] of responses) {
    await assert.rejects(gateway.sendContractCancellationMessage(fixture), /PRIVATE_RECEIPT/);
  }
  reply = '';
  const stalled = gateway.sendContractCancellationMessage(fixture);
  t.mock.timers.tick(3000);
  await assert.rejects(stalled, /PRIVATE_RECEIPT_TIMEOUT/);
  assert.equal(wire.mock.callCount(), 2 + responses.length);
});


function pendingNotice() {
  const notice = { id: 'notice', customerId: 'customer', contractId: null, contractNumber: fixture.contractNumber,
    status: 'PENDING', attemptCount: 0, availableAt: new Date(0) };
  const attempt = { status: '', providerMessageId: null };
  const database = {
    $transaction: async (run: Function) => run(database),
    $queryRaw: async () => [],
    crmCustomer: { findUnique: async () => ({ isActive: true, phoneNumbers: [
      { type: 'mobile', number: fixture.phoneNumber, isActive: true, isPrimary: true },
    ] }) },
    contractCancellationNotice: {
      findMany: async ({ where }) => where.status.in?.includes(notice.status) ? [notice] : [],
      findUnique: async () => notice,
      findUniqueOrThrow: async () => notice,
      update: async ({ data }) => Object.assign(notice, data),
    },
    contractCancellationNoticeAttempt: {
      create: async ({ data }) => Object.assign(attempt, data),
      update: async ({ data }) => Object.assign(attempt, data),
    },
  };
  return { database: database as unknown as PrismaClient, notice, attempt };
}

test('pending scan records uncertain private attempts as UNKNOWN and keeps ordinary delivery on SMS', async t => {
  const { deliverPendingContractCancellationNotices } = await import('../contractCancellationNotice');
  const { default: smsService } = await import('../smsService');
  const ordinary = t.mock.method(smsService, 'sendContractCancellationMessage', async () => ({ success: true, messageId: 404 }));
  const pending = pendingNotice();
  const uncertain = t.mock.fn(async () => { throw Error('PRIVATE_RECEIPT_UNPROVEN'); });
  for (let scan = 0; scan < 2; scan++) {
    await deliverPendingContractCancellationNotices(pending.database, { sendContractCancellationMessage: uncertain });
  }
  assert.equal(uncertain.mock.callCount(), 1);
  assert.equal(ordinary.mock.callCount(), 0);
  assert.equal(pending.notice.status, 'UNKNOWN');
  assert.equal(pending.attempt.status, 'UNKNOWN');
  assert.equal(pending.attempt.providerMessageId, null);
  const normal = pendingNotice();
  await deliverPendingContractCancellationNotices(normal.database);
  assert.equal(ordinary.mock.callCount(), 1);
  assert.equal(normal.notice.status, 'SENT');
  assert.equal(normal.attempt.providerMessageId, '404');
});
