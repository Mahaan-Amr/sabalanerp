import assert from 'node:assert/strict';
import test from 'node:test';
import type { DispatchDeliveryCodeDelivery, PrismaClient } from '@prisma/client';
import { enqueueDispatchDeliveryCode } from '../dispatchDeliveryReceipts';
import { deliverPendingDispatchDeliverySms } from '../dispatchDeliverySmsWorker';

  for (const stage of ['receipt lock', 'claim commit']) {
  test(`a resumed delivery expiring during ${stage} never reaches the provider`, async t => {
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'offline-delivery-worker';
    t.after(() => {
      if (priorSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = priorSecret;
    });
    const issued = new Date('2026-10-01T10:00:00Z');
    t.mock.timers.enable({ apis: ['Date'], now: issued });
    let delivery!: DispatchDeliveryCodeDelivery;
    const receipt = {
      status: 'PENDING', outcomeVersion: 0, deliveryGeneration: 0, confirmationPhone: '09120000000',
      paperConfirmed: false, physicalExitId: 'exit', physicalExit: { snapshot: {}, allocationRevision: { snapshot: {} } },
    };
    const db = {
      $queryRaw: async () => {},
      $transaction: async (run: (tx: PrismaClient) => Promise<unknown>) => run(db),
      dispatchDeliveryReceiptActivation: { findUnique: async () => ({ effectiveAt: issued }) },
      dispatchDeliveryCodeAttemptLimit: { deleteMany: async () => ({ count: 0 }) },
      dispatchDeliveryReceipt: {
        findUnique: async () => receipt,
        update: async ({ data }) => Object.assign(receipt, data),
        findUniqueOrThrow: async () => {
          if (stage === 'receipt lock') t.mock.timers.tick(2_000);
          return receipt;
        },
      },
      dispatchDeliveryCodeDelivery: {
        createMany: async ({ data }) => {
          delivery = { ...data[0], attemptCount: 0 };
          return { count: 1 };
        },
        findMany: async () => [{ ...delivery }],
        updateMany: async ({ where, data }) => {
          if (typeof where.status === 'string' && where.status !== delivery.status) return { count: 0 };
          if (where.attemptCount !== undefined && delivery.attemptCount !== where.attemptCount) return { count: 0 };
          const attemptCount = delivery.attemptCount + (data.attemptCount?.increment ?? 0);
          Object.assign(delivery, data, { attemptCount });
          if (stage === 'claim commit' && data.status === 'SENDING') t.mock.timers.tick(2_000);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;
    await enqueueDispatchDeliveryCode(db, { receiptId: 'receipt', now: issued });
    // Cancellation rebinds this generation without extending the original deadline.
    delivery.outcomeVersion = receipt.outcomeVersion = 2;
    t.mock.timers.tick(delivery.expiresAt.getTime() - Date.now() - 1_000);
    let submissions = 0;
    await deliverPendingDispatchDeliverySms(db, undefined, async () => {
      submissions++;
      return { success: true };
    });
    assert.equal(submissions, 0);
    assert.equal(delivery.attemptCount, stage === 'receipt lock' ? 0 : 1);
    assert.equal(delivery.status, 'NEEDS_ATTENTION');
    assert.equal(delivery.lastError, 'EXPIRED');
  });
}
