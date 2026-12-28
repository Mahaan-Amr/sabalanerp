import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { deliverContractCancellationNotice } from '../contractCancellationNotice';
import { dispatchQueuedHiringInvitation } from '../hrHiringDeliveryPollingService';
import { resendGuardDeliveryCode, DispatchDeliveryRecoveryError } from '../dispatchDeliveryRecovery';
import { PhysicalGateExitService } from '../physicalGateExit';

const activation = new Date('2026-10-01T10:00:00Z');
const issued = new Date(activation.getTime() + 1);

test('buyer submission backs off after each safe failure and holds the fifth for attention', async () => {
  let now = issued;
  let submissions = 0;
  const intent = { id: 'buyer', createdAt: issued, status: 'PENDING', attemptCount: 0,
    availableAt: issued, phoneNumber: '09120000000', physicalExitId: 'exit', physicalExit: { occurredAt: issued } };
  const db = {
    smsTrackingActivation: { findUnique: async () => ({ effectiveAt: activation }) },
    $transaction: async (run: (tx: PrismaClient) => Promise<unknown>) => run(db),
    $executeRawUnsafe: async () => {},
    dispatchBuyerSmsIntent: {
      findUnique: async () => ({ ...intent }),
      update: async ({ data }) => {
        const attemptCount = intent.attemptCount + (data.attemptCount?.increment ?? 0);
        Object.assign(intent, data, { attemptCount });
        return { ...intent };
      },
    },
    dispatchLifecycleAudit: { findFirst: async () => null, create: async () => {} },
    dispatchEvidenceException: { create: async () => {} },
  } as unknown as PrismaClient;
  const service = new PhysicalGateExitService(db, { now: () => now, sendBuyerSms: async () => {
    submissions++;
    return { outcome: 'FAILED', retryable: true, detail: 'rate limited' };
  } });
  for (const minutes of [1, 2, 4, 8]) {
    const next = await service.deliverBuyerSms(intent.id);
    assert.equal(next.status, 'RETRY');
    assert.equal(next.availableAt.getTime() - now.getTime(), minutes * 60_000);
    now = next.availableAt;
  }
  assert.equal((await service.deliverBuyerSms(intent.id)).status, 'NEEDS_ATTENTION');
  intent.status = 'RETRY';
  intent.availableAt = now;
  await assert.rejects(service.deliverBuyerSms(intent.id), /not ready/);
  intent.attemptCount = 0;
  intent.createdAt = activation;
  await assert.rejects(service.deliverBuyerSms(intent.id), /not ready/);
  intent.createdAt = issued;
  intent.physicalExit.occurredAt = activation;
  await assert.rejects(service.deliverBuyerSms(intent.id), /not ready/);
  Object.assign(intent, { physicalExit: null, physicalExitId: null,
    manualOutageExitId: 'manual', manualOutageExit: { actualOccurredAt: new Date(0) } });
  await assert.rejects(service.deliverBuyerSms(intent.id), /not ready/);
  assert.equal(submissions, 5);
});

test('cancellation delivery rejects pre-activation and exhausted claims and holds uncertain submissions', async () => {
  const notice = { id: 'notice', customerId: 'customer', createdAt: activation, attemptCount: 0, status: 'PENDING' };
  const db = {
    smsTrackingActivation: { findUnique: async () => ({ effectiveAt: activation }) },
    $transaction: async (run: (tx: PrismaClient) => Promise<unknown>) => run(db),
    $queryRaw: async () => {},
    contractCancellationNotice: {
      findUnique: async () => ({ ...notice }),
      update: async ({ data }) => Object.assign(notice, data),
    },
    contractCancellationNoticeAttempt: {
      create: async ({ data }) => ({ id: 'attempt', ...data }),
      update: async () => {},
    },
    crmCustomer: { findUnique: async () => ({ isActive: true,
      phoneNumbers: [{ type: 'mobile', number: '09120000000', isActive: true, isPrimary: true }] }) },
  } as unknown as PrismaClient;
  let submissions = 0;
  const deliver = () => deliverContractCancellationNotice(db, notice.id, {
    sendContractCancellationMessage: async () => { submissions++; throw new Error('timeout'); },
  });
  await deliver();
  assert.equal(notice.attemptCount, 0);
  notice.createdAt = issued;
  notice.attemptCount = 5;
  await deliver();
  assert.equal(submissions, 0);
  notice.attemptCount = 4;
  await deliver();
  assert.equal(submissions, 1);
  assert.equal(notice.status, 'UNKNOWN');
});

test('queued hiring invitations stay untouched without activation and skip the backlog before choosing one', async () => {
  let cutoff: Date | null = null;
  let scans = 0;
  const db = {
    smsTrackingActivation: { findUnique: async () => cutoff && { effectiveAt: cutoff } },
    hrCandidateSmsAttempt: {
      findFirst: async ({ where }) => {
        scans++;
        assert.deepEqual(where.createdAt, { gt: activation });
        return null;
      },
    },
  } as unknown as PrismaClient;
  const run = () => dispatchQueuedHiringInvitation(db, async () => assert.fail('unexpected submission'));
  await run();
  assert.equal(scans, 0);
  cutoff = activation;
  await run();
  assert.equal(scans, 1);
});

test('receipt recovery does not issue a replacement code for a historical exit', async () => {
  const receipt = { id: 'receipt', createdAt: issued, status: 'PENDING', confirmationPhone: '09120000000',
    physicalExit: { occurredAt: activation, queueTurn: { driverSource: 'INTERNAL' },
      allocationRevision: { sourceKind: 'SALES_CONTRACT', partnerCaseId: null } } };
  const db = {
    $transaction: async (run: (tx: PrismaClient) => Promise<unknown>) => run(db),
    $queryRaw: async () => {},
    partnerOperationsControl: { findUnique: async () => null },
    dispatchDeliveryReceiptActivation: { findUnique: async () => ({ effectiveAt: new Date(0) }) },
    smsTrackingActivation: { findUnique: async () => ({ effectiveAt: activation }) },
    dispatchDeliveryReceipt: { findUnique: async () => receipt, findUniqueOrThrow: async () => receipt },
  } as unknown as PrismaClient;
  await assert.rejects(resendGuardDeliveryCode(db, { receiptId: receipt.id, actorId: 'guard' }),
    error => error instanceof DispatchDeliveryRecoveryError && error.status === 409);
});
