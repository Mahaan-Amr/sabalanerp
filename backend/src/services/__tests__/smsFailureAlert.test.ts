import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { alertSmsFailure } from '../smsFailureAlert';

function inbox() {
  const users = [
    { id: 'admin', role: 'ADMIN', isActive: true },
    { id: 'inactive', role: 'ADMIN', isActive: false },
    { id: 'staff', role: 'USER', isActive: true },
  ];
  const events = new Map<string, Prisma.NotificationEventCreateInput>();
  const notices: Prisma.NotificationCreateManyInput[] = [];
  const outbox = new Set<string>();
  const db = {
    $transaction: async (run: (tx: unknown) => Promise<void>) => run(db),
    user: {
      findMany: async ({ where }: { where: Partial<typeof users[number]> }) =>
        users.filter(user => Object.entries(where).every(([key, value]) => user[key] === value)),
    },
    notificationPolicyVersion: {
      findFirst: async () => null,
      upsert: async ({ create }) => ({ id: 'policy', ...create }),
    },
    notificationEvent: {
      upsert: async ({ create }) => {
        events.set(create.deduplicationKey, create);
        return { id: create.deduplicationKey };
      },
    },
    notification: {
      createMany: async ({ data, skipDuplicates }) => {
        for (const row of data) {
          if (skipDuplicates && notices.some(n => n.eventId === row.eventId && n.userId === row.userId)) continue;
          notices.push(row);
        }
      },
    },
    notificationOutbox: { upsert: async ({ create }) => outbox.add(create.eventId) },
  } as unknown as PrismaClient;
  return { db, notices, events, outbox };
}

test('SMS failures appear immediately in active admin inboxes with Persian guidance and no raw provider text', async () => {
  const { db, notices, events, outbox } = inbox();
  await alertSmsFailure(db, 27, 'CREDIT');
  assert.deepEqual(notices.map(row => row.userId), ['admin']);
  assert.match(notices[0].title, /پیامک/);
  assert.match(notices[0].message, /27.*اعتبار/);
  assert.equal(outbox.size, 1);
  await alertSmsFailure(db, 27, 'OTP 123456 for 09121234567');
  assert.equal(notices.length, 2);
  assert.doesNotMatch(JSON.stringify([[...events], notices, [...outbox]]), /123456|09121234567/);
});

test('repeated failures group per template and reason for fifteen minutes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 1, 1) });
  const { db, notices } = inbox();
  await Promise.all([alertSmsFailure(db, 27, 'SERVICE'), alertSmsFailure(db, 27, 'SERVICE')]);
  await alertSmsFailure(db, 28, 'SERVICE');
  await alertSmsFailure(db, 27, 'REPORT');
  assert.equal(notices.length, 3);
  t.mock.timers.tick(15 * 60_000);
  await alertSmsFailure(db, 27, 'SERVICE');
  assert.equal(notices.length, 4);
});

test('existing SMS alerts stay private after admin access changes', async () => {
  const { filterCurrentlyAuthorizedNotifications } = await import('../notificationAuthorization');
  const { db, notices } = inbox();
  await alertSmsFailure(db, 27, 'DELIVERY');
  const rows = [{ ...notices[0], id: 'notice', event: null }];
  const visible = (id: string, role: string, isActive = true) =>
    filterCurrentlyAuthorizedNotifications(db, { id, role, isActive }, rows);
  assert.deepEqual(await visible('admin', 'ADMIN'), rows);
  assert.deepEqual(await visible('admin', 'USER'), []);
  assert.deepEqual(await visible('admin', 'ADMIN', false), []);
  assert.deepEqual(await visible('other', 'ADMIN'), []);
});

test('SMS failure delivery stays in the app even if stored channels request only device push', async () => {
  const { deliverPendingNotificationOutbox } = await import('../notificationService');
  const { db, notices } = inbox();
  await alertSmsFailure(db, 27, 'CREDIT');
  const sent: string[] = [];
  const worker = {
    notificationOutbox: {
      findFirst: async () => ({ id: 'outbox', eventId: notices[0].eventId, status: 'PENDING', attempts: 0 }),
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
    notification: {
      findMany: async () => [{
        ...notices[0], id: 'notice', event: null, deliveryAttempts: [],
        user: { id: 'admin', role: 'ADMIN', isActive: true }, policyVersion: { channels: ['WEB_PUSH'] },
      }],
    },
    notificationDeliveryAttempt: { create: async () => ({}) },
  } as unknown as PrismaClient;
  await deliverPendingNotificationOutbox(worker, userId => { sent.push(userId); });
  assert.deepEqual(sent, ['admin']);
});
