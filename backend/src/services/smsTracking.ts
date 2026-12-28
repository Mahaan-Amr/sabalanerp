import type { Prisma } from '@prisma/client';

export async function smsActivation(db: Prisma.TransactionClient) {
  const cutoff = await db.smsTrackingActivation.findUnique({ where: { id: 1 } });
  return cutoff?.effectiveAt ?? null;
}

export async function isFreshSmsWork(db: Prisma.TransactionClient, createdAt: Date) {
  const cutoff = await smsActivation(db);
  return cutoff !== null && createdAt > cutoff;
}

import type { PrismaClient } from '@prisma/client';
import type { SmsSendResult } from './smsService';
import { smsSubmissionIsUnknown } from './smsSubmission';

type Alert = (db: PrismaClient, templateId: number, reason: string) => Promise<void>;

async function notify(alert: Alert, db: PrismaClient, templateId: number, reason: string) {
  try {
    await alert(db, templateId, reason);
  } catch {
    console.error('SMS_ADMIN_ALERT_FAILED', { templateId, reason });
  }
}

function failureReason(result: SmsSendResult) {
  const code = Number((result.rawResponse as { status?: number } | undefined)?.status);
  if (code === 113 || result.error?.includes('قالب یافت نشد')) return 'TEMPLATE';
  if (code === 114 || result.errorCode === 'SMS_PARAMETER_LIMIT') return 'PARAMETER';
  if (code === 102) return 'CREDIT';
  return 'SERVICE';
}

// A durable reservation precedes the POST. No consumer ever submits from this table.
export async function recordSmsSubmission(
  db: PrismaClient, alert: Alert, templateId: number, mobile: string, send: () => Promise<SmsSendResult>,
): Promise<SmsSendResult> {
  let id: string;
  try {
    const row = await db.smsDeliveryRecord.create({
      data: { templateId, recipientSuffix: mobile.replace(/\D/g, '').slice(-4), state: 'SUBMITTING' },
    });
    id = row.id;
  } catch {
    await notify(alert, db, templateId, 'TRACKING');
    return { success: false, submissionSkipped: true, error: 'SMS_TRACKING_UNAVAILABLE' };
  }

  let result: SmsSendResult;
  try { result = await send(); }
  catch { result = { success: false, failureKind: 'NETWORK', error: 'SMS_SUBMISSION_UNKNOWN' }; }
  const accepted = result.success && Number.isSafeInteger(result.messageId) && Number(result.messageId) > 0;
  const uncertain = !accepted && (result.success || smsSubmissionIsUnknown(result));
  const failure = accepted ? null : uncertain ? 'UNKNOWN' : failureReason(result);
  try {
    await db.smsDeliveryRecord.update({
      where: { id },
      data: {
        state: accepted ? 'ACCEPTED' : uncertain ? 'UNKNOWN' : 'REJECTED',
        providerMessageId: accepted ? String(result.messageId) : null,
        nextCheckAt: accepted ? new Date(Date.now() + 60_000) : null,
        failure,
      },
    });
  } catch {
    // A failed receipt write must never turn acceptance into a retry.
    await notify(alert, db, templateId, 'TRACKING');
  }
  if (failure) await notify(alert, db, templateId, failure);
  return result;
}

export async function trackSmsSubmission(templateId: number, mobile: string, send: () => Promise<SmsSendResult>) {
  if (process.env.NODE_ENV !== 'production') return send();
  const { prisma } = await import('../lib/prisma');
  const { alertSmsFailure } = await import('./smsFailureAlert');
  return recordSmsSubmission(prisma, alertSmsFailure, templateId, mobile, send);
}
