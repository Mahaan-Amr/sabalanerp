import { mirrorHiringReport, smsActivation } from './smsTracking';
import { startBackgroundJob } from './backgroundJobLifecycle';
import type { PrismaClient } from '@prisma/client';
import hrHiringSmsGateway, { type HiringSmsResult } from './hrHiringSmsGateway';
import { assertSmsWorkerOwner, getRecoveryRuntimeState } from './recoveryRuntime';
import { publishNotificationEvent } from './notificationService';
import { activeHrActionPermissionsForUser } from './hrAuthorizationService';
import {
  CANDIDATE_SMS_REPORT_WINDOW_MS as REPORT_WINDOW_MS,
  CANDIDATE_SMS_POLL_INTERVAL_MS as POLL_INTERVAL_MS,
  finalizeCandidateSmsAttempt, mapSmsIrDeliveryState,
} from './hrCandidateSmsDelivery';
import { applicantSubjectHash, decryptApplicantOtp } from './hrCandidateAccess';
import { databaseWriteFailure } from '../middleware/writeRequestObserver';
import { setTimeout as delay } from 'node:timers/promises';
export { mapSmsIrDeliveryState } from './hrCandidateSmsDelivery';

export async function readHiringReport(db: PrismaClient, messageId: string, now: Date) {
  const report = await hrHiringSmsGateway.getDeliveryReport(Number(messageId));
  await mirrorHiringReport(db, messageId, report, now);
  return report;
}

export async function dispatchQueuedHiringInvitation(
  prisma: PrismaClient,
  send = (message: { phoneNumber: string; code: string }) => hrHiringSmsGateway.sendInvitation(message),
) {
  assertSmsWorkerOwner();
  const activation = await smsActivation(prisma);
  if (!activation) return;
  const queued = { createdAt: { gt: activation }, dispatchQueuedAt: { not: null }, providerDeliveryState: 'PENDING' };
  const attempt = await prisma.hrCandidateSmsAttempt.findFirst({
    where: { purpose: 'INVITATION', ...queued },
    orderBy: [{ dispatchQueuedAt: 'asc' }, { id: 'asc' }],
    select: { id: true, referenceId: true, applicationId: true, initiatedByUserId: true },
  });
  if (!attempt) return;
  const invitation = await prisma.hrCandidateInvitation.findFirst({
    where: { id: attempt.referenceId, applicationId: attempt.applicationId, revokedAt: null,
      expiresAt: { gt: new Date() }, overlapExpiresAt: null,
      application: { stage: { not: 'CLOSED' }, archivedAt: null } },
    select: { id: true, mobileSnapshot: true, otpCiphertext: true },
  });
  const code = invitation && decryptApplicantOtp(invitation.mobileSnapshot, invitation.otpCiphertext);
  // A claimed attempt is never sent automatically again. If the process stops
  // around the provider call, the existing uncertain-delivery policy applies.
  const claimed = await prisma.hrCandidateSmsAttempt.updateMany({
    where: { id: attempt.id, ...queued },
    data: { dispatchQueuedAt: null, dispatchStartedAt: new Date() },
  });
  if (!claimed.count) return;

  let result: HiringSmsResult;
  if (!invitation || !code) {
    result = { success: false, failureKind: 'PROVIDER_REJECTION', error: 'دعوت‌نامه دیگر قابل ارسال نیست.' };
  } else {
    try {
      assertSmsWorkerOwner();
      result = await send({ phoneNumber: invitation.mobileSnapshot, code });
    } catch {
      result = { success: false, failureKind: 'NETWORK', error: 'نتیجه ارسال پیامک مشخص نیست.' };
    }
  }

  const now = new Date();
  const storeOutcome = () => prisma.$transaction(async tx => {
    // The provider result can be persisted again after an uncertain commit.
    // Only the transaction that closes the pending attempt writes the audit.
    const pending = await tx.hrCandidateSmsAttempt.updateMany({
      where: { id: attempt.id, providerDeliveryState: 'PENDING', providerLastCheckedAt: null },
      data: { providerLastCheckedAt: now },
    });
    if (!pending.count) return;
    const finalized = await finalizeCandidateSmsAttempt({ prisma: tx, attemptId: attempt.id, ...result, now });
    if (invitation) {
      await tx.hrCandidateInvitation.updateMany({
        where: { id: invitation.id, revokedAt: null },
        data: { providerMessageId: finalized.providerMessageId,
          providerDeliveryState: finalized.providerDeliveryState, providerLastCheckedAt: now },
      });
      if (result.success) {
        await tx.hrCandidateInvitation.updateMany({
          // Do not shorten the life of an invitation issued while the call was in flight.
          where: { applicationId: attempt.applicationId, id: { not: invitation.id }, revokedAt: null,
            overlapExpiresAt: null, expiresAt: { gt: now }, createdAt: { lt: finalized.createdAt } },
          data: { overlapExpiresAt: new Date(now.getTime() + 30 * 60_000) },
        });
        await tx.hrCandidateAccessThrottle.deleteMany({
          where: { subjectKind: 'PHONE', subjectHash: applicantSubjectHash('PHONE', invitation.mobileSnapshot) },
        });
      }
    }
    const outcome = finalized.providerDeliveryState === 'ACCEPTED' ? 'SENT'
      : finalized.providerDeliveryState === 'FAILED' ? 'FAILED' : 'UNKNOWN';
    await tx.hrHiringAudit.create({
      data: { applicationId: attempt.applicationId, actorKind: 'SYSTEM', eventType: `CANDIDATE_INVITATION_${outcome}`,
        payloadJson: { invitationId: attempt.referenceId, attemptId: attempt.id, initiatedByUserId: attempt.initiatedByUserId } },
    });
  });
  for (const pause of [0, 100, 400]) {
    if (pause) await delay(pause);
    try {
      await storeOutcome();
      return;
    } catch (error) {
      if (pause === 400 || !databaseWriteFailure(error)) throw error;
    }
  }
}

export const startQueuedHiringInvitations = (prisma: PrismaClient) => startBackgroundJob({
  name: 'startQueuedHiringInvitations',
  intervalMs: 2_000,
  run: () => getRecoveryRuntimeState().mode === 'NORMAL'
    ? dispatchQueuedHiringInvitation(prisma)
    : Promise.resolve(),
});

const actionPermissionRecipientIds = async (prisma: PrismaClient, permissionCode: string, at: Date) => {
  const users = await prisma.user.findMany({ where: { isActive: true }, select: { id: true } });
  const permissions = await Promise.all(users.map(({ id }) => activeHrActionPermissionsForUser(prisma, id, at)));
  return users.filter((_user, index) => permissions[index].includes(permissionCode)).map(({ id }) => id);
};

export const pollHiringInvitationDelivery = async (prisma: PrismaClient, now = new Date()) => {
  const windowStart = new Date(now.getTime() - REPORT_WINDOW_MS);
  await prisma.hrCandidateSmsAttempt.updateMany({
    where: {
      providerDeliveryState: 'PENDING',
      providerMessageId: null,
      dispatchQueuedAt: null,
      OR: [{ dispatchStartedAt: { lt: windowStart } }, { dispatchStartedAt: null, createdAt: { lt: windowStart } }],
    },
    data: { providerDeliveryState: 'UNKNOWN', providerLastCheckedAt: now },
  });
  const rows = await prisma.hrCandidateSmsAttempt.findMany({
    where: {
      providerMessageId: { not: null },
      providerDeliveryState: { notIn: ['DELIVERED', 'FAILED'] },
      AND: [{ OR: [{ dispatchStartedAt: { gt: windowStart } }, { dispatchStartedAt: null, createdAt: { gt: windowStart } }] }],
      OR: [
        { providerLastCheckedAt: null },
        { providerLastCheckedAt: { lte: new Date(now.getTime() - POLL_INTERVAL_MS) } }
      ]
    },
    take: 100,
    orderBy: { createdAt: 'asc' }
  });
  if (!rows.length) return { checked: 0, updated: 0 };
  let updated = 0;
  const failureRecipientIds = await actionPermissionRecipientIds(prisma, 'MANAGE_RECRUITMENT_CASE', now);
  for (const attempt of rows) {
    if (!attempt.providerMessageId) continue;
    const report = await readHiringReport(prisma, attempt.providerMessageId, now);
    const state = report.success ? mapSmsIrDeliveryState(report.deliveryState) : 'UNKNOWN';
    await prisma.$transaction(async (tx) => {
      await tx.hrCandidateSmsAttempt.update({
        where: { id: attempt.id },
        data: {
          providerDeliveryState: state,
          providerDeliveryCode: report.deliveryState ?? null,
          providerResultJson: JSON.parse(JSON.stringify(report)),
          providerDeliveryAt: report.deliveryDateTime ? new Date(report.deliveryDateTime * 1000) : null,
          providerLastCheckedAt: now
        }
      });
      if (attempt.purpose === 'INVITATION') {
        await tx.hrCandidateInvitation.updateMany({
          where: { id: attempt.referenceId },
          data: {
            providerDeliveryState: state,
            providerDeliveryAt: report.deliveryDateTime ? new Date(report.deliveryDateTime * 1000) : null,
            providerLastCheckedAt: now,
          },
        });
      }
      if (state === 'FAILED' && attempt.providerDeliveryState !== 'FAILED') {
        if (failureRecipientIds.length) await publishNotificationEvent(tx, {
          type: 'HIRING_INVITATION_SMS_FAILED',
          deduplicationKey: `hiring-candidate-sms-failed:${attempt.id}`,
          recipientIds: failureRecipientIds,
          workspace: 'hr',
          feature: 'hr_hiring',
          resourceType: 'HrJobApplication',
          resourceId: attempt.applicationId,
          referenceId: attempt.applicationId,
          actionUrl: `/dashboard/hr/hiring/${attempt.applicationId}`,
          payload: { purpose: attempt.purpose, attemptId: attempt.id },
        });
      }
    });
    updated += 1;
  }
  return { checked: rows.length, updated };
};

export const notifyOverduePreIdentityChecklist = async (prisma: PrismaClient, now = new Date()) => {
  const items = await prisma.hrPreIdentityChecklistItem.findMany({
    where: {
      dueAt: { lt: now }, overdueNotifiedAt: null, status: { in: ['PENDING', 'IN_PROGRESS'] },
      application: { stage: { not: 'CLOSED' }, disposition: null }
    },
    include: { application: { include: { candidate: true, position: true } } },
    take: 100,
    orderBy: { dueAt: 'asc' }
  });
  if (!items.length) return { notified: 0 };
  const recipientIds = await actionPermissionRecipientIds(prisma, 'MANAGE_RECRUITMENT_CASE', now);
  for (const item of items) {
    await prisma.$transaction(async (tx) => {
      if (recipientIds.length) await publishNotificationEvent(tx, {
        type: 'HIRING_CHECKLIST_OVERDUE',
        deduplicationKey: `hiring-checklist-overdue:${item.id}`,
        recipientIds,
        workspace: 'hr',
        feature: 'hr_hiring',
        resourceType: 'HrJobApplication',
        resourceId: item.applicationId,
        referenceId: item.applicationId,
        actionUrl: `/dashboard/hr/hiring/${item.applicationId}`,
        payload: {
          itemTitle: item.title,
          candidateName: `${item.application.candidate.firstName} ${item.application.candidate.lastName}`,
          positionTitle: item.application.position?.title || 'جایگاه حذف‌شده',
        },
      });
      await tx.hrPreIdentityChecklistItem.update({ where: { id: item.id }, data: { overdueNotifiedAt: now } });
    });
  }
  return { notified: items.length };
};

export const startHiringInvitationDeliveryPolling = (prisma: PrismaClient) => {
  const run = () => {
    if (getRecoveryRuntimeState().mode !== 'NORMAL') return Promise.resolve();
    return Promise.all([
      pollHiringInvitationDelivery(prisma),
      notifyOverduePreIdentityChecklist(prisma)
    ]).then(() => undefined).catch((error) => console.error('HR hiring background polling failed:', error));
  };
  return startBackgroundJob({ name: 'startHiringInvitationDeliveryPolling', intervalMs: POLL_INTERVAL_MS, run });
};
