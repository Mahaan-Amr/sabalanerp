import type { Prisma } from '@prisma/client';
import { readBoundPricedAllocation } from '../allocationPricingReadModel';
import { pricedAllocationIntegrityHash } from '../pricedAllocationLedger';
import type { StatementAdjustmentSnapshot } from '../statementAdjustment';
import { guardPhysicalExitIntegrityHash } from '../physicalGateExit';
import { amountInToman } from './money';
import { readSellerDispatchLines, readSellerInvoiceLines, sellerDispatchLoadings, type SellerInvoiceLine } from './dispatchInvoiceLines';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

const adjustmentFields = {id: true, snapshot: true, integrityHash: true} as const;
const postedCorrections = {where: {status: 'POSTED'}, select: {id: true, integrityHash: true, reversalOfId: true,
  lines: {select: {id: true, returnEvidenceId: true}},
  statementAdjustment: {select: adjustmentFields}, salesInvoiceCorrection: {select: adjustmentFields}}} as const;
type PostedCorrection = Prisma.DispatchCorrectionGetPayload<{select: typeof postedCorrections.select}>;

function lineCorrections(row: SellerInvoiceLine, corrections: PostedCorrection[], original: CommitmentEvidence) {
  const changes: CommitmentEvidence[] = [];
  for (const correction of corrections) {
    const adjustment = correction.statementAdjustment ?? correction.salesInvoiceCorrection;
    if (!adjustment) continue;
    const saved = adjustment.snapshot as unknown as StatementAdjustmentSnapshot;
    if (!saved || !Array.isArray(saved.lines) || typeof saved.currency !== 'string' || saved.waybillId !== row.binding.waybillId || saved.correctionId !== correction.id ||
        saved.adjustmentId !== adjustment.id || saved.correctionIntegrityHash !== correction.integrityHash ||
        saved.currency.toUpperCase() !== row.currency || pricedAllocationIntegrityHash(saved) !== adjustment.integrityHash) continue;
    for (const delta of saved.lines) {
      if (delta.contractId !== row.contractId || delta.contractItemId !== row.contractItemId ||
          delta.productRowId !== row.line.productRowId || delta.unit !== row.line.unit) continue;
      const source = correction.lines.find(line => line.id === delta.correctionLineId);
      const amountToman = amountInToman(delta.netAmountDelta, row.currency);
      if (!source || !amountToman) continue;
      const note = [original.note, 'اصلاح ارسال ' + correction.id, saved.reason,
        source.returnEvidenceId && 'بازگشت نگهبانی ' + source.returnEvidenceId,
        correction.reversalOfId && 'برگشت اصلاح ' + correction.reversalOfId].filter(Boolean).join(' · ');
      if (row.binding.corrections.includes(adjustment.integrityHash)) {
        original.note = note;
      } else {
        changes.push({...original, id: original.id + '/' + adjustment.id + '/' + source.id, note, amountToman});
      }
    }
  }
  return changes;
}

const exitFields = {id: true, allocationRevisionId: true, waybillId: true, queueTurnId: true,
  snapshot: true, integrityHash: true, allocationRevision: {select: {loadingId: true, commercialPricing: {select: {revisionId: true}},
    partnerPricing: {select: {allocationRevisionId: true}}, _count: {select: {pricingReferences: true}}}},
  waybill: {select: {number: true, dispatchCorrections: postedCorrections}}} as const;
const documentFields = {id: true, number: true, sourceHash: true, loadingId: true, snapshot: true} as const;

export async function outboundCargo(context: CommitmentEvidenceContext): Promise<CommitmentEvidence[]> {
  const {db, month} = context;
  const loading = await sellerDispatchLoadings(context);
  const window = {gte: month.start, lt: month.end};
  const [guard, paper] = await Promise.all([
    db.guardPhysicalExit.findMany({where: {occurredAt: window, allocationRevision: {loading}},
      select: {...exitFields, occurredAt: true, recordedAt: true}}),
    db.manualOutageExit.findMany({where: {status: 'REGISTERED', actualOccurredAt: window, allocationRevision: {loading, physicalExit: null}},
      select: {...exitFields, actualOccurredAt: true, recordedAt: true, paperNumber: true}}),
  ]);
  const exits = [...guard.map(exit => ({...exit, paperNumber: null})), ...paper.map(exit => ({...exit, occurredAt: exit.actualOccurredAt}))];
  const evidence: CommitmentEvidence[] = [];
  for (const exit of exits) {
    const snapshot = exit.snapshot;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
        guardPhysicalExitIntegrityHash(snapshot) !== exit.integrityHash ||
        snapshot.allocationRevisionId !== exit.allocationRevisionId || snapshot.waybillId !== exit.waybillId ||
        snapshot.queueTurnId !== exit.queueTurnId || !exit.recordedAt) continue;
    const actualTime = exit.paperNumber ? snapshot.actualOccurredAt : snapshot.occurredAt;
    if (actualTime !== exit.occurredAt.toISOString()) continue;
    if (exit.paperNumber && (snapshot.paperNumber !== exit.paperNumber || snapshot.recordedAt !== exit.recordedAt.toISOString())) continue;
    if ('salesInvoiceId' in snapshot && typeof snapshot.salesInvoiceId !== 'string') continue;
    // Older Guard and paper exits predate the invoice ID in the exit snapshot. Only an unambiguous original
    // invoice issued by departure and still valid at registration can explain that physical movement.
    const candidates = await db.salesDispatchInvoice.findMany({where: {loadingId: exit.allocationRevision.loadingId,
      issuedAt: {lte: exit.occurredAt}, ...(typeof snapshot.salesInvoiceId === 'string' ? {id: snapshot.salesInvoiceId} :
        {OR: [{voidedAt: null}, {voidedAt: {gt: exit.recordedAt}}]})}, select: documentFields, take: 2});
    if (candidates.length > 1) continue;
    const [invoice] = candidates;
    let lines: SellerInvoiceLine[];
    if (invoice) {
      lines = await readSellerInvoiceLines(context, invoice);
    } else {
      const revision = exit.allocationRevision;
      if ('salesInvoiceId' in snapshot || !(revision.commercialPricing || revision.partnerPricing || revision._count.pricingReferences) ||
          typeof snapshot.allocationIntegrityHash !== 'string' || typeof snapshot.waybillIntegrityHash !== 'string') continue;
      const priced = await readBoundPricedAllocation(db, exit.allocationRevisionId);
      lines = await readSellerDispatchLines(context, {loadingId: revision.loadingId, currency: priced.currency,
        evidence: [{revisionId: exit.allocationRevisionId, waybillId: exit.waybillId, allocationHash: snapshot.allocationIntegrityHash,
          waybillHash: snapshot.waybillIntegrityHash, pricing: priced.pricingVersions, corrections: [], financialRecordIds: []}],
        lines: priced.lines.map(line => ({key: line.allocationRevisionLineId, productRowId: line.productRowId, unit: line.unit,
          driverId: exit.queueTurnId, contractNumber: '', label: '', netAmount: line.netAmount}))});
    }
    for (const row of lines) {
      const {line, binding, amountToman} = row;
      if (binding.revisionId !== exit.allocationRevisionId || binding.waybillId !== exit.waybillId ||
          binding.waybillHash !== snapshot.waybillIntegrityHash || binding.allocationHash !== snapshot.allocationIntegrityHash ||
          line.driverId !== exit.queueTurnId) continue;
      const original: CommitmentEvidence = {source: {kind: 'cargo', contractId: row.contractId, contractNumber: line.contractNumber,
        caseNumber: row.partnerCaseNumber, loadingId: exit.allocationRevision.loadingId, summary: 'خروج بار'}, id: exit.id + '/' + line.key, occurredAt: exit.occurredAt, reference: exit.waybill.number.toString(), amountToman,
        note: [exit.paperNumber ? 'خروج دستی ' + exit.paperNumber : 'خروج نگهبانی', snapshot.driverSource === 'PERSONAL_PICKUP' && 'سواری شخصی',
          invoice ? 'فاکتور ' + invoice.number : 'تخصیص ' + exit.allocationRevisionId, row.partnerCaseNumber && 'پرونده همکار ' + row.partnerCaseNumber,
          'قرارداد ' + line.contractNumber, line.label].filter(Boolean).join(' · ')};
      evidence.push(original, ...lineCorrections(row, exit.waybill.dispatchCorrections, original));
    }
  }
  return evidence;
}
