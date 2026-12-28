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
