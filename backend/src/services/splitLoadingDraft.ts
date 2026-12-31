import { Prisma } from '@prisma/client';
import type { RevisionRef } from '@sabalanerp/partner-sales-contracts';
import { appendQueueEvent, GuardQueueConflictError } from './guardDriverQueue';
import { allocateLoadingNumber } from './logisticsLoadingNumber';
import { assertCanonicalDispatchCommandAllowed } from './dispatchCutover';
import { preparePartnerLoadingQueueChange } from './partnerSales/fulfillment/loadingQueue';

const conflict = () => new GuardQueueConflictError('تخصیص رانندگان تغییر کرده یا سهم محصولات کامل نیست. پیش‌نویس را دوباره بررسی کنید.');

export async function splitLoadingDraft(tx: Prisma.TransactionClient, input: {
  loadingId: string; actorId: string; expected?: RevisionRef; turnIds: string[];
}) {
  const owner = await preparePartnerLoadingQueueChange(tx, { ...input, reason: 'تفکیک پیش‌نویس چندراننده‌ای' }, 'ALLOCATE');
  if (!owner.ok) throw new GuardQueueConflictError('دسترسی یا نسخهٔ پرونده همکار معتبر نیست.');
  await assertCanonicalDispatchCommandAllowed(tx);
  const keys = [...input.turnIds.map(id => 'GUARD_QUEUE:' + id), 'LOGISTICS_LOADING:' + input.loadingId];
  for (const key of keys.sort()) await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
  const source = await tx.logisticsLoading.findUnique({ where: { id: input.loadingId }, include: {
    lines: true, guardQueueTurns: { where: { status: 'RESERVED_FOR_LOADING' } },
    canonicalAllocationDrafts: { include: { lines: true } }, driverAssignments: true,
  } });
  if (!source || source.status !== 'DRAFT' || source.vehiclePairId || source.driverAssignments.length ||
      source.sepidarLoadingReference || source.guardQueueTurns.length !== input.turnIds.length ||
      source.canonicalAllocationDrafts.length !== input.turnIds.length || new Set(input.turnIds).size !== input.turnIds.length ||
      input.turnIds.length < 2 || source.guardQueueTurns.some(t => t.driverSource === 'PERSONAL_PICKUP' || !input.turnIds.includes(t.id))) throw conflict();
  const ordinary = source.sourceKind === 'SALES_CONTRACT';
  const allLines = source.canonicalAllocationDrafts.flatMap(d => d.lines);
  if (ordinary) {
    for (const row of source.lines) {
      const shares = allLines.filter(l => l.sourceContractItemId === row.sourceContractItemId);
      if (!shares.length || shares.some(l => l.unit !== row.unit) ||
          !shares.reduce((sum, l) => sum.plus(l.quantity), new Prisma.Decimal(0)).equals(row.quantity)) throw conflict();
    }
  } else if (Array.isArray(source.partnerDraftRowIds) &&
      source.partnerDraftRowIds.some(id => !allLines.some(l => l.productRowId === id))) throw conflict();
  const result: { id: string; loadingNumber: string }[] = [];
  for (const turnId of input.turnIds) {
    const draft = source.canonicalAllocationDrafts.find(d => d.queueTurnId === turnId);
    if (!draft?.lines.length || draft.lines.some(l => l.quantity.lte(0) || l.sourceKind !== source.sourceKind)) throw conflict();
    const partnerDraftRowIds = ordinary ? Prisma.DbNull : draft.lines.map(l => l.productRowId);
    const target = result.length === 0
      ? await tx.logisticsLoading.update({ where: { id: source.id }, data: { partnerDraftRowIds } })
      : await tx.logisticsLoading.create({ data: {
          loadingNumber: await allocateLoadingNumber(tx), createdBy: input.actorId, customerId: source.customerId,
          projectId: source.projectId, loadingDate: source.loadingDate, notes: source.notes, sourceKind: source.sourceKind,
          partnerCaseId: source.partnerCaseId, partnerCaseRevision: source.partnerCaseRevision,
          partnerIntegrityHash: source.partnerIntegrityHash, partnerDeliveryId: source.partnerDeliveryId,
          partnerSourceHash: source.partnerSourceHash, partnerSourceSnapshot: source.partnerSourceSnapshot ?? Prisma.DbNull,
          partnerDraftRowIds,
        } });
    if (ordinary) {
      if (target.id === source.id) await tx.logisticsLoadingLine.deleteMany({ where: { loadingId: source.id } });
      for (const share of draft.lines) {
        const row = source.lines.find(l => l.sourceContractItemId === share.sourceContractItemId);
        if (!row) throw conflict();
        await tx.logisticsLoadingLine.create({ data: {
          loadingId: target.id, sourceContractId: row.sourceContractId, sourceContractItemId: row.sourceContractItemId,
          productRowId: row.productRowId, productId: row.productId, unit: row.unit, notes: row.notes,
          quantity: share.quantity, productSnapshot: row.productSnapshot ?? Prisma.DbNull,
          sourceSnapshot: row.sourceSnapshot ?? Prisma.DbNull,
          calculationSnapshot: { formula: 'direct', calculatedQuantity: share.quantity.toFixed() },
        } });
      }
    }
    await tx.logisticsAllocationDraft.update({ where: { id: draft.id }, data: { loadingId: target.id } });
    await tx.guardDriverQueueTurn.update({ where: { id: turnId }, data: { loadingId: target.id } });
    await appendQueueEvent(tx, { turnId, actorId: input.actorId, eventType: 'LOADING_DRAFT_SPLIT',
      fromStatus: 'RESERVED_FOR_LOADING', toStatus: 'RESERVED_FOR_LOADING',
      payload: { previousLoadingId: source.id, loadingId: target.id, draftId: draft.id } });
    result.push({ id: target.id, loadingNumber: target.loadingNumber });
  }
  return result;
}
