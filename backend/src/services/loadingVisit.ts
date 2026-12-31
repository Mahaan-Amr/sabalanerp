import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { appendQueueEvent, GuardQueueConflictError, isGuardQueueTurnCurrentlyReady } from './guardDriverQueue';
import { assertCanonicalDispatchCommandAllowed } from './dispatchCutover';
import { preparePartnerLoadingQueueChange } from './partnerSales/fulfillment/loadingQueue';
import type { RevisionRef } from '@sabalanerp/partner-sales-contracts';

type Tx = Prisma.TransactionClient;
const conflict = (message = 'وضعیت بارگیری تغییر کرده است. صفحه را به‌روز کنید.') => new GuardQueueConflictError(message);
export const visitStatus = ['RESERVED_FOR_LOADING', 'LOADING_FINALIZED'] as const;

export async function visitForLoading(tx: Tx, loadingId: string) {
  const turns = await tx.guardDriverQueueTurn.findMany({ where: {
    OR: [{ loadingId }, { visitLoadings: { some: { id: loadingId } } }],
  }, take: 2 });
  return turns.length === 1 && turns[0].driverSource !== 'PERSONAL_PICKUP' ? turns[0] : null;
}

export async function changeVisit(tx: Tx, input: {
  loadingId: string; actorId: string; manager: boolean; action: string; version: number;
  targetId?: string; expected?: RevisionRef; order?: string[];
}) {
  const { actorId, loadingId, action, targetId } = input;
  const turn = await visitForLoading(tx, loadingId);
  if (!turn?.loadingId || !visitStatus.some(s => s === turn.status) || turn.visitVersion !== input.version) throw conflict();
  const members = await tx.logisticsLoading.findMany({ where: {
    OR: [{ visitTurnId: turn.id }, { id: turn.loadingId }], status: { in: ['DRAFT','FINALIZED'] },
  }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!members.some(m => m.id === loadingId)) throw conflict();
  for (const m of members) {
    const source = await preparePartnerLoadingQueueChange(tx, { loadingId: m.id, actorId,
      correlationId: randomUUID(), reason: 'مدیریت بارگیری‌های یک مراجعه' }, action === 'discard' && m.id === targetId ? 'DELETE_DRAFT' : 'RELEASE');
    if (!source.ok) throw conflict('مجوز تغییر بارگیری‌های این مراجعه را ندارید.');
  }
  await assertCanonicalDispatchCommandAllowed(tx);
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'GUARD_QUEUE:' + turn.id);
  if (['begin','attach','reopen'].includes(action) && !await isGuardQueueTurnCurrentlyReady(tx, turn)) throw conflict('راننده یا خودرو برای بارگیری آماده نیست.');
  let adding = turn.addingLoading;
  let primary = turn.loadingId;
  const waybills = await tx.accountingDispatchWaybill.findMany({ where: { status: 'ISSUED',
    candidate: { allocationRevision: { queueTurnId: turn.id } } }, select: { id: true } });
  const waybillId = { in: waybills.map(w => w.id) };
  const reopened = await tx.guardDriverQueueEvent.findFirst({ where: { turnId: turn.id, eventType: 'VISIT_LOADINGS_CHANGED',
    payload: { path: ['action'], equals: 'reopen' } }, orderBy: { recordedAt: 'desc' } });
  const confirmed = await tx.dispatchExitAuthorization.count({ where: {
    waybillId, ...(reopened && { issuedAt: { gte: reopened.recordedAt } }),
  } });
  if (action === 'replace') {
    if (adding || !targetId || turn.status !== 'RESERVED_FOR_LOADING' || members.some(m => m.status !== 'DRAFT'))
      throw conflict('تغییر راننده فقط برای مجموعهٔ پیش‌نویس ممکن است.');
    const next = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: targetId } });
    if (next.driverSource === 'PERSONAL_PICKUP' || next.status !== 'AVAILABLE_FOR_LOADING' || next.loadingId ||
        (next.projectReturnStatus && !next.projectReturnReleasedAt) || !await isGuardQueueTurnCurrentlyReady(tx, next))
      throw conflict('رانندهٔ جایگزین در صف آمادهٔ بارگیری نیست.');
    const ids = members.map(m => m.id);
    const reserved = await tx.guardDriverQueueTurn.updateMany({ where: { id: next.id, status: 'AVAILABLE_FOR_LOADING', loadingId: null },
      data: { status: 'RESERVED_FOR_LOADING', loadingId: primary, reservedAt: new Date(), reservedBy: actorId, visitVersion: { increment: 1 } } });
    if (!reserved.count) throw conflict();
    await tx.logisticsAllocationDraft.updateMany({ where: { loadingId: { in: ids }, queueTurnId: turn.id }, data: { queueTurnId: next.id } });
    await tx.logisticsLoading.updateMany({ where: { id: { in: ids } }, data: { visitTurnId: next.id } });
    await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: { status: 'AVAILABLE_FOR_LOADING', loadingId: null,
      reservedAt: null, reservedBy: null, visitVersion: { increment: 1 } } });
    const payload = { loadingId, action, previousTurnId: turn.id, targetId, loadingIds: ids };
    await appendQueueEvent(tx, { turnId: turn.id, actorId, eventType: 'RESERVATION_RELEASED',
      fromStatus: turn.status, toStatus: 'AVAILABLE_FOR_LOADING', payload });
    await appendQueueEvent(tx, { turnId: next.id, actorId, eventType: 'RESERVED_FOR_LOADING',
      fromStatus: next.status, toStatus: 'RESERVED_FOR_LOADING', payload });
    return { primary, version: next.visitVersion + 1 };
  }
  if (action === 'begin' || action === 'reopen') {
    if (adding || (action === 'reopen' && !input.manager)) throw conflict();
    if (confirmed && action !== 'reopen') throw conflict('بازگشایی پس از تأیید راننده فقط توسط مدیر یا ادمین ممکن است.');
    if (await tx.manualOutageExit.count({ where: { queueTurnId: turn.id, status: { not: 'SPOILED' } } })) throw conflict();
    const now = new Date();
    await tx.dispatchPickupVerification.updateMany({ where: { candidate: { allocationRevision: { queueTurnId: turn.id } } },
      data: { expiresAt: now } });
    await tx.dispatchOtpChallenge.updateMany({ where: { session: { waybillId, status: 'ACTIVE' }, invalidatedAt: null },
      data: { invalidatedAt: now } });
    await tx.dispatchConfirmationSession.updateMany({ where: { waybillId, status: 'ACTIVE' },
      data: { status: 'CANCELLED', cancelledAt: now } });
    if (action === 'reopen') await tx.dispatchExitAuthorization.updateMany({ where: { waybillId, status: 'ACTIVE' },
      data: { status: 'REVOKED', revokedBy: actorId, revokedAt: now, revocationReason: 'بازگشایی برای افزودن بارگیری' } });
    await tx.logisticsLoading.update({ where: { id: primary }, data: { visitTurnId: turn.id } });
    adding = true;
  } else if (action === 'attach') {
    if (!adding || !targetId || members.some(m => m.id === targetId)) throw conflict();
    const source = await preparePartnerLoadingQueueChange(tx, { loadingId: targetId, actorId,
      expected: input.expected, reason: 'افزودن بارگیری برای همین راننده', correlationId: randomUUID() }, 'RESERVE');
    if (!source.ok) throw conflict();
    const changed = await tx.logisticsLoading.updateMany({ where: {
      id: targetId, createdBy: actorId, status: 'DRAFT', visitTurnId: null, guardQueueTurns: { none: {} },
      driverAssignments: { none: {} }, canonicalAllocationDrafts: { none: {} }, vehiclePairId: null,
    }, data: { visitTurnId: turn.id, deliveryOrder: Math.max(...members.map(m => m.deliveryOrder)) + 1 } });
    if (changed.count !== 1) throw conflict('فقط یک پیش‌نویس تازه و بدون راننده قابل افزودن است.');
    adding = false;
  } else if (action === 'abort' && adding) {
    adding = false;
  } else if (action === 'discard' && !adding) {
    const target = members.find(m => m.id === targetId && m.status === 'DRAFT');
    if (!target) throw conflict();
    await tx.logisticsLoading.update({ where: { id: target.id }, data: { status: 'CANCELLED',
      cancelledBy: actorId, cancelledAt: new Date(), cancellationReason: 'انصراف از بارگیری پیش‌نویس' } });
    await tx.logisticsAllocationDraft.deleteMany({ where: { loadingId: target.id, queueTurnId: turn.id } });
    if (members.length === 1) {
      await tx.guardDriverQueueTurn.update({ where: { id: turn.id }, data: { status: 'AVAILABLE_FOR_LOADING', loadingId: null,
        reservedAt: null, reservedBy: null, finalizedAt: null, finalizedBy: null, visitVersion: { increment: 1 } } });
      await appendQueueEvent(tx, { turnId: turn.id, actorId, eventType: 'RESERVATION_RELEASED', fromStatus: turn.status,
        toStatus: 'AVAILABLE_FOR_LOADING', payload: { loadingId, action } });
      return { primary: null, version: turn.visitVersion + 1 };
    }
    if (target.id === primary) primary = members.find(m => m.id !== target.id)!.id;
  } else if (action === 'order' && Array.isArray(input.order) && input.order.length === members.length &&
    members.every(m => input.order!.includes(m.id)) && !confirmed) {
    for (const [deliveryOrder,id] of input.order.entries()) await tx.logisticsLoading.update({ where: { id }, data: { deliveryOrder } });
  } else throw conflict();
  const update = await tx.guardDriverQueueTurn.updateMany({ where: { id: turn.id, visitVersion: input.version, status: turn.status },
    data: { addingLoading: adding, loadingId: primary, visitVersion: { increment: 1 } } });
  if (!update.count) throw conflict();
  await appendQueueEvent(tx, { turnId: turn.id, actorId, eventType: 'VISIT_LOADINGS_CHANGED', fromStatus: turn.status,
    toStatus: turn.status, payload: { loadingId, action, targetId: targetId ?? null, order: input.order ?? null,
      loadingIds: members.map(m => m.id), affectedWaybillIds: waybillId.in, version: input.version + 1 } });
  return { primary, version: input.version + 1 };
}

// A session binds the sorted waybill snapshots, not just the driver or the row used to open it.
export async function activeVisitBills(tx: Tx, turnId: string, Failure: new (message: string) => Error) {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'GUARD_QUEUE:' + turnId);
  const turn = await tx.guardDriverQueueTurn.findUniqueOrThrow({ where: { id: turnId },
    select: { addingLoading: true, visitVersion: true, status: true, visitLoadings: {
      where: { status: { in: ['DRAFT','FINALIZED'] } }, select: { id: true, status: true }, orderBy: { id: 'asc' },
    } } });
  if (turn.addingLoading || turn.visitLoadings.some(m => m.status === 'DRAFT'))
    throw new Failure('لجستیک در حال افزودن بارگیری است. پس از تأیید بار جدید یا انصراف، تأیید هویت راننده را دوباره آغاز کنید.');
  await assertNoGuardDiscrepancy(tx,turnId,Failure);
  if (!turn.visitLoadings.length) return null;
  if (turn.status !== 'LOADING_FINALIZED') throw new Failure('وضعیت خروج راننده تغییر کرده است.');
  const bills = await tx.accountingDispatchWaybill.findMany({ where: {
    status: 'ISSUED', candidate: { status: 'ACCEPTED', allocationRevision: {
      queueTurnId: turnId, sealedAt: { not: null }, loadingId: { in: turn.visitLoadings.map(m => m.id) },
    } },
  }, select: { id: true, integrityHash: true, number: true, candidate: { select: {
    allocationRevision: { select: { id: true, loadingId: true, partnerCaseId: true, lines: { select: { sourceContractId: true } } } },
  } } }, orderBy: { id: 'asc' } });
  if (bills.length !== turn.visitLoadings.length || new Set(bills.map(b => b.candidate.allocationRevision.loadingId)).size !== bills.length)
    throw new Failure('ابتدا بارنامه و فاکتور همهٔ بارگیری‌های فعال این مراجعه را صادر کنید.');
  return { bills, evidence: { version: turn.visitVersion, turnId, waybills: bills.map(b => ({
    id: b.id, hash: b.integrityHash, number: b.number.toString(),
  })) } };
}

export async function assertNoGuardDiscrepancy(tx: Tx, turnId: string, Failure: new (message: string) => Error) {
  const block = await tx.dispatchExitAuthorization.findFirst({ where: {
    guardDiscrepancy: true, waybill: { status: 'ISSUED', candidate: { allocationRevision: { queueTurnId: turnId } } },
  }, select: { waybill: { select: { number: true } } } });
  if (block) throw new Failure('گارد برای بارنامهٔ ' + block.waybill.number + ' مغایرت ثبت کرده است. ابتدا بارنامه را اصلاح یا رسماً لغو کنید.');
}

export async function invalidateRelatedConfirmations(tx: Tx, waybillId: string, actorId: string, at: Date, reason: string) {
  const bill = await tx.accountingDispatchWaybill.findUnique({ where: { id: waybillId },
    select: { candidate: { select: { allocationRevision: { select: { loading: { select: { visitTurnId: true } } } } } } } });
  const turnId = bill?.candidate.allocationRevision.loading.visitTurnId;
  if (!turnId) return;
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'GUARD_QUEUE:' + turnId);
  const scope = { candidate: { allocationRevision: { queueTurnId: turnId } } };
  await tx.dispatchExitAuthorization.updateMany({ where: { waybill: scope, waybillId: { not: waybillId }, status: 'ACTIVE' },
    data: { status: 'REVOKED', revokedAt: at, revokedBy: actorId, revocationReason: reason } });
  await tx.dispatchConfirmationSession.updateMany({ where: { waybill: scope, status: 'ACTIVE' },
    data: { status: 'CANCELLED', cancelledAt: at } });
  await tx.dispatchPickupVerification.updateMany({ where: scope, data: { expiresAt: at } });
  await tx.guardDriverQueueTurn.update({ where: { id: turnId }, data: { visitVersion: { increment: 1 } } });
}
