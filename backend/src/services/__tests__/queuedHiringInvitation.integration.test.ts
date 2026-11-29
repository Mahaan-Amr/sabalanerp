import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { encryptApplicantOtp } from '../hrCandidateAccess';
import { dispatchQueuedHiringInvitation } from '../hrHiringDeliveryPollingService';

test('concurrent invitation workers send once and persist their outcome after the provider call', async () => {
  const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/sabalanerp'
    && url.port === '55432', 'Existing local Docker database required');
  const schema = 'qa_hiring_sms_' + randomUUID().replaceAll('-', '');
  const owner = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  url.searchParams.set('schema', schema);
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    await owner.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    for (const table of ['hr_candidate_sms_attempts', 'hr_candidate_invitations',
      'hr_candidate_access_throttles', 'hr_hiring_audits']) {
      await owner.$executeRawUnsafe(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
    }
    await owner.$executeRawUnsafe(`ALTER TABLE "${schema}"."hr_candidate_sms_attempts" ADD COLUMN IF NOT EXISTS "dispatchQueuedAt" TIMESTAMP(3)`);
    await owner.$executeRawUnsafe(`ALTER TABLE "${schema}"."hr_candidate_sms_attempts" ADD COLUMN IF NOT EXISTS "dispatchStartedAt" TIMESTAMP(3)`);
    await owner.$executeRawUnsafe(`CREATE TYPE "${schema}"."HrApplicationStage" AS ENUM ('RECEIVED', 'CLOSED')`);
    await owner.$executeRawUnsafe(`CREATE TABLE "${schema}".hr_job_applications (
      id text PRIMARY KEY, stage "${schema}"."HrApplicationStage" NOT NULL, "archivedAt" TIMESTAMP(3))`);
    const now = new Date();
    const mobile = '09120000001';
    const applicationId = randomUUID();
    await db.$executeRaw`INSERT INTO hr_job_applications (id, stage) VALUES (${applicationId}, 'RECEIVED')`;
    const invitation = await db.hrCandidateInvitation.create({ data: {
      applicationId, mobileSnapshot: mobile, otpHash: 'fixture',
      otpCiphertext: encryptApplicantOtp(mobile, '123456'), expiresAt: new Date(now.getTime() + 60_000), createdBy: 'actor',
    } });
    const attempt = await db.hrCandidateSmsAttempt.create({ data: {
      applicationId, purpose: 'INVITATION', referenceId: invitation.id,
      attemptNumber: 1, dispatchQueuedAt: now,
    } });
    let enterProvider!: () => void;
    let releaseProvider!: () => void;
    const entered = new Promise<void>(resolve => { enterProvider = resolve; });
    const release = new Promise<void>(resolve => { releaseProvider = resolve; });
    let sends = 0;
    const send = async (input: { phoneNumber: string; code: string }) => {
      sends++;
      assert.deepEqual(input, { phoneNumber: mobile, code: '123456' });
      enterProvider();
      await release;
      return { success: true, messageId: 42 };
    };
    const first = dispatchQueuedHiringInvitation(db, send);
    try {
      await Promise.race([entered, first.then(() => { throw new Error('Provider was not called'); })]);
      await dispatchQueuedHiringInvitation(db, send);
      assert.equal(sends, 1);
    } finally {
      releaseProvider();
      await first;
    }
    const recorded = await db.hrCandidateSmsAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    assert.equal(recorded.providerDeliveryState, 'ACCEPTED');
    assert.equal(recorded.providerMessageId, '42');
    assert.equal(recorded.dispatchQueuedAt, null);
    assert.equal(await db.hrHiringAudit.count({ where: { applicationId, eventType: 'CANDIDATE_INVITATION_SENT' } }), 1);
  } finally {
    await db.$disconnect();
    await owner.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await owner.$disconnect();
  }
});
