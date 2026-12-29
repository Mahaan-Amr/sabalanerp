import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { recordSmsSubmission } from '../smsTracking';

test('a failed tracking reservation prevents the provider call even if alert storage is down', async () => {
  const db = { smsDeliveryRecord: { create: async () => { throw Error('offline'); } } } as unknown as PrismaClient;
  let posts = 0;
  let alerts = 0;
  const result = await recordSmsSubmission(db, async () => { alerts++; throw Error('offline'); }, 1, '0000',
    async () => { posts++; return { success: true, messageId: 77 }; });
  assert.equal(posts, 0);
  assert.equal(alerts, 1);
  assert.equal(result.submissionSkipped, true);
  assert.equal(result.success, false);
});

test('a lost acknowledgement remains uncertain with no requeue or second POST', async () => {
  let posts = 0;
  const updates: {state: string; nextCheckAt: Date | null}[] = [];
  const db = { smsDeliveryRecord: {
    create: async () => ({ id: 'attempt' }),
    update: async ({ data }) => updates.push(data),
  } } as unknown as PrismaClient;
  const alerts: string[] = [];
  await recordSmsSubmission(db, async (_, __, reason) => { alerts.push(reason); }, 1, '0000',
    async () => { posts++; throw Error('connection lost'); });
  assert.equal(posts, 1);
  assert.deepEqual(alerts, ['UNKNOWN']);
  assert.equal(updates[0].state, 'UNKNOWN');
  assert.equal(updates[0].nextCheckAt, null);
});
