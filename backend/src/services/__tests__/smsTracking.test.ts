import test from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { isFreshSmsWork } from '../smsTracking';

test('activation excludes old and boundary work, and missing activation cannot enable sending', async () => {
  const db = (activation: Date | null) => ({
    smsTrackingActivation: { findUnique: async () => activation && { effectiveAt: activation } },
  }) as unknown as PrismaClient;
  assert.equal(await isFreshSmsWork(db(null), new Date(101)), false);
  for (const t of [0, 100, 101]) {
    assert.equal(await isFreshSmsWork(db(new Date(100)), new Date(t)), t === 101);
  }
});

import { recordSmsSubmission } from '../smsTracking';

function harness() {
  const events: string[] = [];
  const stored: object[] = [];
  const db = { smsDeliveryRecord: {
    create: async ({ data }: { data: object }) => { events.push('reserve'); stored.push(data); return { id: 'attempt' }; },
    update: async ({ data }: { data: object }) => { events.push('finish'); stored.push(data); },
  } } as unknown as PrismaClient;
  return { db, events, stored, alert: async (_db: PrismaClient, _id: number, reason: string) => { events.push(reason); } };
}

test('provider rejection records only safe metadata and raises an immediate template alert', async () => {
  const h = harness();
  await recordSmsSubmission(h.db, h.alert, 42, '09120000000', async () => {
    h.events.push('post');
    return { success: false, failureKind: 'HTTP', httpStatus: 400, rawResponse: { status: 113, code: 'secret' } };
  });
  assert.deepEqual(h.events, ['reserve', 'post', 'finish', 'TEMPLATE']);
  assert.doesNotMatch(JSON.stringify(h.stored), /09120000000|secret/);
});

test('a provider acceptance survives a failed write and a failed alert with exactly one POST', async () => {
  const h = harness();
  h.db.smsDeliveryRecord.update = (() => { throw Error('unavailable'); }) as never;
  let posts = 0;
  const result = await recordSmsSubmission(h.db, async () => { throw Error(); }, 42, '0000', async () => {
    posts++;
    return { success: true, messageId: 123 };
  });
  assert.equal(posts, 1);
  assert.equal(result.messageId, 123);
});

import { checkSmsReports } from '../smsTracking';

test('polling only reads provider reports and distinguishes carrier acceptance, delivery and failure', async () => {
  const events: string[] = [];
  const now = new Date();
  const rows = [1, 2, 3, 5, 6, 8].map(n => ({
    id: String(n), providerMessageId: String(n), templateId: 42, createdAt: now, state: 'ACCEPTED',
  }));
  const db = { smsDeliveryRecord: {
    findMany: async () => rows,
    updateMany: async ({ data }: { data: {state: string} }) => { events.push(data.state); return { count: 1 }; },
  } } as unknown as PrismaClient;
  await checkSmsReports(db, async id => ({ success: true, deliveryState: id }), async () => {}, now);
  assert.deepEqual(events, ['DELIVERED', 'UNDELIVERED', 'ACCEPTED', 'ACCEPTED', 'UNDELIVERED', 'ACCEPTED']);
});

test('unconfigured templates leave a rejected record and a template alert', async () => {
  const h = harness();
  await recordSmsSubmission(h.db, h.alert, 0, '0000', async () => ({
    success: false, submissionSkipped: true, errorCode: 'SMS_TEMPLATE_MISSING',
  }));
  assert.deepEqual(h.events, ['reserve', 'finish', 'TEMPLATE']);
  assert.equal((h.stored[1] as { state: string }).state, 'REJECTED');
});

test('generic polling expires records before GET and leaves active hiring reports to HR', async () => {
  const now = new Date();
  const expired = new Date(now.getTime() - 86_400_000);
  const gets: number[] = [];
  const updates: string[] = [];
  const db = { smsDeliveryRecord: {
    findMany: async () => [42, 343660, 763918, 894291].map((templateId, index) => ({
      id: String(index), providerMessageId: String(index + 1), templateId,
      createdAt: index ? now : expired, state: 'ACCEPTED',
    })),
    updateMany: async ({ data }: { data: {state: string} }) => { updates.push(data.state); return { count: 1 }; },
  } } as unknown as PrismaClient;
  await checkSmsReports(db, async id => { gets.push(id); return { success: true, deliveryState: 1 }; }, async () => {}, now);
  assert.deepEqual(gets, []);
  assert.deepEqual(updates, ['UNKNOWN']);
});

import { pollHiringInvitationDelivery } from '../hrHiringDeliveryPollingService';
import hrHiringSmsGateway from '../hrHiringSmsGateway';

test('one hiring report updates both the candidate and the tracked delivery', async t => {
  const states: string[] = [];
  const now = new Date();
  const report = t.mock.method(hrHiringSmsGateway, 'getDeliveryReport', async () => ({ success: true, deliveryState: 1 }));
  const db = {
    user: { findMany: async () => [] },
    $transaction: async (run: (tx: PrismaClient) => unknown) => run(db),
    hrCandidateSmsAttempt: {
      findMany: async () => [{ id: 'offer', purpose: 'OFFER', providerMessageId: '123', createdAt: now }],
      updateMany: async () => {},
      update: async ({ data }: { data: { providerDeliveryState: string } }) => states.push(data.providerDeliveryState),
    },
    smsDeliveryRecord: {
      findUnique: async () => ({ id: 'tracked', templateId: 894291, state: 'ACCEPTED', createdAt: now }),
      updateMany: async ({ data }: { data: { state: string } }) => { states.push(data.state); return { count: 1 }; },
    },
  } as unknown as PrismaClient;
  await pollHiringInvitationDelivery(db, now);
  assert.equal(report.mock.callCount(), 1);
  assert.deepEqual(states, ['DELIVERED', 'DELIVERED']);
});

test('accepted hiring messages show the HR five-minute schedule immediately', async () => {
  const h = harness();
  const start = Date.now();
  await recordSmsSubmission(h.db, h.alert, 343660, '0000', async () => ({ success: true, messageId: 123 }));
  assert.ok((h.stored[1] as { nextCheckAt: Date }).nextCheckAt.getTime() >= start + 300_000);
});
