import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from './accountingLedgerPrismaRepository';
import { resolveCustomerWorkspace } from './accountingCustomerWorkspace';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from './accountingCustomerTreasury';

function validDay(day: unknown, today: string): day is string {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= today
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

export async function recordCustomerCollection(database: PrismaClient, accountId: string, actor: CustomerTreasuryActor, body: unknown) {
  if (actor.profile === 'VIEWER') throw new AccountingCustomerTreasuryError('ACCOUNTING_WRITE_FORBIDDEN', 'مجوز ثبت پیگیری ندارید.', 403);
  const input = (body ?? {}) as Record<string, unknown>;
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  const { previousId, reminderDate, promiseDate = null, amountRials = null } = input;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tehran' }).format(new Date());
  if (!note || note.length > 1000 || (previousId !== null && typeof previousId !== 'string')
    || (reminderDate !== null && !validDay(reminderDate, today))
    || ((promiseDate !== null || amountRials !== null) && (!reminderDate || !validDay(promiseDate, today)
      || typeof amountRials !== 'string' || !/^[1-9]\d{0,19}$/.test(amountRials)))) {
    throw new AccountingCustomerTreasuryError('INVALID_COLLECTION', 'شرح پیگیری، تاریخ امروز یا بعد از آن و مبلغ صحیح وعده را بررسی کنید.', 400);
  }

  return database.$transaction(async tx => {
    const { profile } = await resolveCustomerWorkspace(tx, accountId,{actorId:actor.id,write:true});
    if (!profile) throw new AccountingCustomerTreasuryError('CUSTOMER_PROFILE_REQUIRED', 'پیگیری وصول به پرونده مالی نیاز دارد.');
    // One active plan per account. Serialize changes before comparing the version the editor saw.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('customer-collection'), hashtext(${profile.id}))`;
    const current = await tx.accountingLedgerAuditEntry.findFirst({
      where: collectionFilter(profile.id), orderBy: { sequence: 'desc' }, select: { id: true },
    });
    if ((current?.id ?? null) !== previousId) {
      throw new AccountingCustomerTreasuryError('COLLECTION_CHANGED', 'پیگیری دیگری ثبت شده است. پرونده را به‌روزرسانی کنید.');
    }
    const owner = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { firstName: true, lastName: true } });
    const details = { previousId, reminderDate, promiseDate, amountRials, ownerName: `${owner.firstName} ${owner.lastName}`.trim() };
    await createAccountingLedgerPrismaRepository(tx, true).appendAudit({
      ...collectionFilter(profile.id), actorId: actor.id, effectiveProfile: actor.profile, correlationId: randomUUID(),
      reason: note, sessionContext: details, payloadHash: hashAccountingEvidence({ ...details, note }),
    });
    return customerCollectionHistory(tx, profile.id);
  });
}

const collectionFilter = (profileId: string) => ({
  entityType: 'CUSTOMER_ACCOUNT', entityId: profileId, action: 'CUSTOMER_COLLECTION_FOLLOW_UP', result: 'SUCCEEDED',
} as const);

export async function customerCollectionHistory(tx: Prisma.TransactionClient, profileId: string, asOf?: Date) {
  const events = await tx.accountingLedgerAuditEntry.findMany({
    where: { ...collectionFilter(profileId), ...(asOf && { createdAt: { lte: asOf } }) },
    orderBy: { sequence: 'desc' },
    select: { id: true, createdAt: true, actorId: true, reason: true, sessionContext: true },
  });
  return events.map(({ id, createdAt, actorId, reason, sessionContext }) => {
    const { reminderDate, promiseDate, amountRials, ownerName } = sessionContext as {
      reminderDate: string | null; promiseDate: string | null; amountRials: string | null; ownerName: string;
    };
    return { id, createdAt, ownerId: actorId, ownerName, note: reason, reminderDate, promiseDate, amountRials };
  });
}
