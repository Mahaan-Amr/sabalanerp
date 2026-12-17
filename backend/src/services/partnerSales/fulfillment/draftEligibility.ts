import { readAccountingDispatchContinuity } from '../../accountingDispatchContinuity';
import { AccountingDispatchCandidateStatus, Prisma } from '@prisma/client';
import { FulfillmentViewSchema } from '@sabalanerp/partner-sales-contracts';
import { ExactQuantityDecimal } from '../../exactQuantity';
import { hasPartnerDraftSettlement } from '../accounting/draftSettlement';
import { PARTNER_INTERNAL_ACCOUNTING_SOURCE } from '../accounting/source';
import { hasPartnerDraftFinancialApproval } from '../accounting/draftApproval';
import { authorizePartnerTechnicalRollout } from '../authorization/technicalRollout';
import { readCurrentPartnerCaseViews } from '../cases/lifecycle';
import { partnerPredecessorIsFrozen } from '../corrections/mutationFreeze';
import { PartnerQuantityEvidenceConflictError, readPartnerRepairQuantityProjection, readPartnerShipmentQuantityProjection, synchronizePartnerContractedQuantities } from './quantityStore';
import { readPartnerDraftManagerApproval } from './draftManagerApproval';
import { hasEffectivePartnerLoadingRevision, isFinalPartnerLoadingContract } from './effectiveRevision';

export async function readPartnerDraftCase(tx: Prisma.TransactionClient, caseId: string) {
  const current = await readCurrentPartnerCaseViews(tx, caseId);
  if (current?.row.state !== 'COMMITTED' || !current.accounting || !current.row.customerContractId || !current.row.internalRecordId) return null;
  const projection = current.row.head.internalProjection as Prisma.JsonObject | null;
  const fulfillment = FulfillmentViewSchema.safeParse(projection?.fulfillment);
  if (!fulfillment.success) return null;
  const contract = await tx.salesContract.findUnique({ where: { id: current.row.customerContractId },
    include: { customer: { select: { isActive: true } } } });
  if (!contract?.customer?.isActive || contract.partnerCaseId !== caseId || !isFinalPartnerLoadingContract(contract) ||
      !await hasEffectivePartnerLoadingRevision(tx, fulfillment.data.owner)) return null;
  return { row: current.row, contract, view: fulfillment.data, accounting: current.accounting };
}

export async function hasPartnerDraftAuthority(tx: Prisma.TransactionClient, draftCase: NonNullable<Awaited<ReturnType<typeof readPartnerDraftCase>>>) {
  return await hasPartnerDraftFinancialApproval(tx, { owner: draftCase.view.owner, internalRecordId: draftCase.view.recordId }) ||
    Boolean(await readPartnerDraftManagerApproval(tx, draftCase.contract, draftCase.view.owner)) ||
    await hasPartnerDraftSettlement(tx, draftCase.accounting, draftCase.row.profile.userId);
}

/** Effective corrections carry forward existing obligations and can initialize
 * missing logistics evidence when an independently current basis exists. */
export async function synchronizeCorrectedPartnerDraftQuantities(tx: Prisma.TransactionClient, caseId: string) {
  const draftCase = await readPartnerDraftCase(tx, caseId);
  const initialize = draftCase !== null && await hasPartnerDraftAuthority(tx, draftCase);
  await synchronizePartnerContractedQuantities(tx, caseId, { initialize });
}

/** Shared selection rule for customer search, the delivery picker and a fresh
 * draft request. Selection reads existing quantity evidence only. */
export async function readLoadablePartnerDraftDeliveries(tx: Prisma.TransactionClient, caseId: string,
  rolloutOperation: 'COMMITTED_FULFILLMENT' | 'READ_COMMITTED_FULFILLMENT' = 'COMMITTED_FULFILLMENT') {
  const draftCase = await readPartnerDraftCase(tx, caseId);
  const absence = Boolean((await readAccountingDispatchContinuity(tx)).activatedAt);
  if (!draftCase || !(await authorizePartnerTechnicalRollout(tx, draftCase.row.profileId, rolloutOperation)).ok ||
      await partnerPredecessorIsFrozen(tx, caseId, draftCase.view.owner.revision)) return [];
  if (!absence) {
    const record = await tx.accountingFinancialRecord.findFirst({ where: {
      sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, sourceId: draftCase.view.recordId,
      kind: 'INVOICE_CANDIDATE', status: { not: 'VOIDED' }, voidedAt: null,
    }, select: { id: true } });
    if (!record || !await hasPartnerDraftAuthority(tx, draftCase)) return [];
  }
  const projection = await (absence ? readPartnerRepairQuantityProjection(tx, draftCase.view)
    : readPartnerShipmentQuantityProjection(tx, caseId)).catch(error => {
    if (error instanceof PartnerQuantityEvidenceConflictError) return null;
    throw error;
  });
  if (!projection) return [];
  const balances = new Map(projection.rows.map(row => [row.productRowId, row]));
  const used = await tx.logisticsAllocationRevisionLine.groupBy({
    by: ['partnerDeliveryId', 'productRowId'],
    where: { sourceKind: 'PARTNER_CASE', partnerCaseId: caseId, revision: {
      candidate: { status: { in: [AccountingDispatchCandidateStatus.PENDING, AccountingDispatchCandidateStatus.ACCEPTED] } },
    } },
    _sum: { quantity: true },
  });
  const usedByRow = new Map(used.map(row => [JSON.stringify([row.partnerDeliveryId, row.productRowId]), row._sum.quantity]));
  return draftCase.view.deliveries.flatMap(delivery => {
    const remainingRows = delivery.items.flatMap(item => {
      const balance = balances.get(item.productRowId);
      const allocated = new ExactQuantityDecimal(usedByRow.get(JSON.stringify([delivery.deliveryId, item.productRowId])) ?? 0);
      if (balance?.health !== 'CURRENT' || !balance.quantities || allocated.lt(0)) return [];
      const available = new ExactQuantityDecimal(balance.quantities.availableToLoad);
      const deliveryRemaining = new ExactQuantityDecimal(item.quantity).sub(allocated);
      const quantity = available.lt(deliveryRemaining) ? available : deliveryRemaining;
      return quantity.gt(0) ? [{ productRowId: item.productRowId, quantity: quantity.toFixed() }] : [];
    });
    return remainingRows.length ? [{ ...delivery, owner: draftCase.view.owner, remainingCount: remainingRows.length, remainingRows,
      contractNumber: draftCase.contract.contractNumber, customerId: draftCase.contract.customerId }] : [];
  });
}
