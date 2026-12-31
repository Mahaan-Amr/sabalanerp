import assert from 'node:assert/strict';
import test from 'node:test';
import type { DispatchConfirmationSession, PrismaClient } from '@prisma/client';
import { DispatchConfirmationService } from '../dispatchConfirmation';

for (const directOtp of [false, true]) {
test(`confirmation resumes its session or authorization with direct OTP ${directOtp ? 'on' : 'off'}`, async () => {
  const at = new Date('2026-11-16T08:00:00Z');
  const waybill = {
    id: 'waybill', status: 'ISSUED', integrityHash: 'snapshot',
    candidate: { allocationRevision: { queueTurn: { id: 'legacy-turn', driverSource: 'INTERNAL', internalDriverId: 'driver' } } },
  };
  const driver = { id: 'driver', personnelId: 'personnel', status: 'ACTIVE',
    personnel: { isActive: true }, eligibilityPeriods: [{ status: 'ELIGIBLE' }] };
  let session: DispatchConfirmationSession | undefined;
  let authorization: { id: string; sessionId: string; method: string; driverSource: string; waybillIntegrityHash: string } | null = null;
  const auditEvents: string[] = [];
  const deliveries: string[] = [];
  let challenge: { expiresAt: Date; resendAfter: Date } | undefined;
  const tx = {
    $executeRaw: async () => undefined,
    $executeRawUnsafe: async () => undefined,
    accountingDispatchContinuity: { findUniqueOrThrow: async () => ({ activatedAt: directOtp ? at : null, revision: directOtp ? 1 : 0 }) },
    dispatchCutoverControl: { findUnique: async () => null },
    crossWorkspaceDuty: { findFirst: async () => null },
    guardDriverQueueTurn: { findUniqueOrThrow: async () => ({ visitLoadings: [], addingLoading: false }) },
    accountingDispatchWaybill: { findUnique: async () => waybill },
    internalDriverProfile: { findUniqueOrThrow: async () => driver, findUnique: async () => driver },
    personnel: { findUnique: async () => ({ id: driver.personnelId, internalDriverProfile: driver }) },
    driverBiometricEnrollment: { findFirst: async () => ({ id: 'enrollment' }),
      findFirstOrThrow: async () => ({ confirmationPhone: '09120000000' }) },
    dispatchOtpChallenge: { findFirst: async () => challenge, updateMany: async () => ({ count: 0 }),
      create: async ({ data }: { data: typeof challenge }) => { challenge = data; } },
    dispatchExitAuthorization: { findMany: async () => [], findFirst: async ({ where }: { where: { guardDiscrepancy?: boolean } }) => where.guardDiscrepancy ? null : authorization },
    dispatchConfirmationSession: {
      findMany: async () => [],
      findUnique: async () => session,
      findFirst: async () => session,
      create: async ({ data }: { data: DispatchConfirmationSession }) => {
        if (session) throw new Error('Unique constraint: dispatch_confirmation_sessions_one_active');
        session = { ...data, id: 'session', status: 'ACTIVE' };
        return session;
      },
    },
    dispatchLifecycleAudit: {
      findFirst: async () => null,
      create: async ({ data }: { data: { eventType: string } }) => { auditEvents.push(data.eventType); },
    },
  };
  const prisma = { ...tx, $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
  const service = new DispatchConfirmationService(prisma, {
    connector: {} as never, vault: {} as never, otpSecret: 'resume-test-secret', now: () => at,
    sendOtp: async message => { deliveries.push(message.code); },
  });
  const input = { waybillId: waybill.id, actorId: 'operator', workstationId: 'ACCOUNTING-01' };
  const started = await service.startSession(input);
  assert.equal(started.method, directOtp ? 'INTERNAL_FALLBACK' : 'INTERNAL_BIOMETRIC');
  assert.deepEqual(await service.startSession(input), started);
  assert.equal(deliveries.length, directOtp ? 1 : 0);
  if (directOtp) assert.match(deliveries[0], /^\d{6}$/);
  await assert.rejects(service.startSession({ ...input, actorId: 'other-operator' }), /نوبت فعال/);
  await assert.rejects(service.startSession({ ...input, workstationId: 'ACCOUNTING-02' }), /نوبت فعال/);
  authorization = { id: 'exit-authorization', sessionId: started.id, method: started.method,
    driverSource: 'INTERNAL', waybillIntegrityHash: waybill.integrityHash };
  assert.deepEqual(await service.startSession(input), {
    id: started.id, waybillId: waybill.id, status: 'CONFIRMED',
    method: started.method, driverSource: 'INTERNAL', authorization: { id: authorization.id },
  });
  assert.deepEqual(auditEvents, ['SESSION_STARTED']);
});
}
