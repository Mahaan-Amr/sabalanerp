import { Prisma, type AccountingPaymentStatus } from '@prisma/client';
import { readPartnerInvoiceSource } from '../partnerSales/accounting/invoiceSource';
import { assertPartnerAccountingWitnesses, readPartnerReceivableEvidence } from '../partnerSales/accounting/receivableEvidence';
import { ordinaryReceiptContracts } from '../sellerCommitments/ordinaryReceiptContracts';
import { commitmentActorIsPartner, commitmentContractWhere, commitmentPartnerCaseVisible } from '../sellerCommitments/contractScope';
import { amountInToman, CommitmentDecimal } from '../sellerCommitments/money';
import { treasuryPaymentIds } from '../sellerCommitments/treasuryCollections';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';
import type { GoalMetricResult } from './metrics';
import { verifiedCollectionMovements } from './collectionMovements';
import { currentTreasuryShares, postedCommercialObligations } from './treasuryObligations';

type Obligation = {contractId: string; dueAt: Date; due: Prisma.Decimal; collected: Prisma.Decimal};
const zero = () => new CommitmentDecimal(0);
const unavailable: GoalMetricResult = {actual: null, evidence: []};

function datedCollection(payment: AccountingPaymentStatus, end: Date) {
  const movements = verifiedCollectionMovements(payment);
  if (!movements) return null;
  const metadata = payment.metadata as {collectionMovements?: unknown} | null;
  if (!movements.length && (!Array.isArray(metadata?.collectionMovements) ||
    !['CHECK', 'CASH', 'BANK_TRANSFER', 'CARD'].includes(payment.method))) return zero();
  const collected = movements.filter(movement => movement.occurredAt < end)
    .reduce((sum, movement) => sum.plus(movement.amount), zero());
  return amountInToman(collected, payment.currency)?.times(10) ?? null;
}


async function realizedContracts(context: CommitmentEvidenceContext, saleKind?: string) {
  const {db, access, sellerId} = context;
  const profile = await commitmentActorIsPartner(db, access);
  const ordinaryIds: string[] = [];
  const cases = new Map<string, {caseId: string; contractId: string}>();
  if (!profile && saleKind !== 'PARTNER') {
    ordinaryIds.push(...(await ordinaryReceiptContracts(context)).keys());
  }
  if (saleKind !== 'ORDINARY') {
    const partner = await db.partnerSaleCase.findMany({where: {internalRecordId: {not: null},
      customerContract: {is: {AND: [commitmentContractWhere(access, sellerId), {realizedSellerId: sellerId, partnerKind: 'PARTNER_CUSTOMER'}]}}},
      select: {id: true, internalRecordId: true, customerContractId: true}});
    for (const row of partner) {
      if (!row.internalRecordId || !row.customerContractId) continue;
      if (await commitmentPartnerCaseVisible(db, access, sellerId, row.id)) {
        cases.set(row.internalRecordId, {caseId: row.id, contractId: row.customerContractId});
      }
    }
  }
  return {ordinaryIds, cases};
}

async function recordedObligations(context: CommitmentEvidenceContext, sources: Awaited<ReturnType<typeof realizedContracts>>) {
  const {db, month} = context;
  const {ordinaryIds, cases} = sources;
  if (!ordinaryIds.length && !cases.size) return {obligations: [], receiptIds: []};
  const due = await db.accountingReceivable.findMany({where: {
    status: {not: 'VOIDED'}, dueDate: {gte: month.start, lt: month.end},
    OR: [{contractId: {in: ordinaryIds}}, {contractId: null, invoiceRecord: {is: {
      sourceKind: 'PARTNER_INTERNAL_RECORD', sourceId: {in: [...cases.keys()]}, status: {in: ['ISSUED','POSTED']},
    }}}],
  }, include: {invoiceRecord: true, paymentStatuses: true}});
  const obligations: Obligation[] = [];
  const receiptIds: string[] = [];
  for (const item of due) {
    if (item.invoiceRecord?.status === 'VOIDED') continue;
    const caseSource = cases.get(item.invoiceRecord?.sourceId ?? '');
    let validate = (_payment: AccountingPaymentStatus) => true;
    if (caseSource && item.invoiceRecord) {
      try {
        const {preparation} = await readPartnerInvoiceSource(db, item.invoiceRecord, caseSource.caseId);
        readPartnerReceivableEvidence(item, preparation);
        validate = payment => {
          try { assertPartnerAccountingWitnesses(payment.metadata, preparation); return true; }
          catch { return false; }
        };
      } catch {
        return null;
      }
    }
    const contractId = item.contractId ?? caseSource?.contractId;
    const original = amountInToman(item.originalAmount, item.currency)?.times(10);
    if (!contractId || !original || original.isNegative()) return null;
    let collected = zero();
    for (const payment of item.paymentStatuses) {
      if (payment.contractId !== item.contractId || payment.receivableId !== item.id || !validate(payment)) return null;
      const share = datedCollection(payment, month.end);
      if (share === null) return null;
      if (share.gt(0)) receiptIds.push(payment.id);
      collected = collected.plus(share);
    }
    if (collected.gt(original)) return null;
    obligations.push({contractId, dueAt: item.dueDate, due: original, collected});
  }
  return {obligations, receiptIds};
}

export async function collectionObligationsBySeller(context: CommitmentEvidenceContext, sellerIds: string[], saleKind?: string) {
  const sources: Awaited<ReturnType<typeof realizedContracts>> = {ordinaryIds: [], cases: new Map()};
  const sellerByContract = new Map<string, string>();
  const obligations = new Map<string, Obligation[]>();
  for (const sellerId of sellerIds) {
    const sellerSources = await realizedContracts({...context, sellerId}, saleKind);
    obligations.set(sellerId, []);
    for (const contractId of [...sellerSources.ordinaryIds, ...[...sellerSources.cases.values()].map(row => row.contractId)]) {
      if (sellerByContract.has(contractId)) return null;
      sellerByContract.set(contractId, sellerId);
    }
    sources.ordinaryIds.push(...sellerSources.ordinaryIds);
    for (const [id, source] of sellerSources.cases) sources.cases.set(id, source);
  }
  const recorded = await recordedObligations(context, sources);
  if (!recorded) return null;
  const posted = await postedCommercialObligations(context, [...sources.ordinaryIds, ...[...sources.cases.values()].map(row => row.contractId)]);
  const contractsWithRecordedObligations = new Set(recorded.obligations.map(item => item.contractId));
  // Coexisting balances for the same contract need an explicit migration identity before they can be combined.
  if (posted.some(item => contractsWithRecordedObligations.has(item.contractId))) return null;
  const linkedReceipts = posted.length ? await treasuryPaymentIds(context.db, recorded.receiptIds) : new Set<string>();
  const shares = await currentTreasuryShares(context, posted);
  if (!shares || shares.sharedLegacySources.some(id => linkedReceipts.has(id))) return null;
  const items = [...recorded.obligations];
  for (const item of posted) {
    const collected = shares.byOpenItem.get(item.id) ?? zero();
    if (collected.isNegative() || collected.gt(item.due)) return null;
    items.push({...item, collected});
  }
  for (const item of items) {
    const sellerId = sellerByContract.get(item.contractId);
    if (!sellerId) return null;
    obligations.get(sellerId)!.push(item);
  }
  return obligations;
}

export function collectionTotals(items: readonly Obligation[]) {
  const denominator = items.reduce((sum, item) => sum.plus(item.due), zero());
  const numerator = items.reduce((sum, item) => sum.plus(item.collected), zero());
  const actual = denominator.gt(0) ? numerator.times(100).div(denominator).toDecimalPlaces(2) : null;
  return {denominator, actual};
}

export async function collectionRate(context: CommitmentEvidenceContext, saleKind?: string): Promise<GoalMetricResult> {
  const items = (await collectionObligationsBySeller(context, [context.sellerId], saleKind))?.get(context.sellerId);
  if (!items) return unavailable;
  const {denominator, actual} = collectionTotals(items);
  if (!actual) return unavailable;
  const evidence = items.sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime()).map((item, index) => {
    const share = item.collected.times(100).div(denominator).toDecimalPlaces(2, CommitmentDecimal.ROUND_DOWN);
    return {id: 'row-' + (index + 1), occurredAt: item.dueAt, reference: 'مطالبه سررسیدشده', value: share.toFixed(),
      note: `وصول ${item.collected.div(10).toFixed()} از ${item.due.div(10).toFixed()} تومان`};
  });
  // Assign the rounding remainder to a contributing obligation so detail stays additive.
  const firstContribution = items.findIndex(item => item.collected.gt(0));
  if (firstContribution >= 0) {
    const displayed = evidence.reduce((sum, row) => sum.plus(row.value), zero());
    evidence[firstContribution].value = new CommitmentDecimal(evidence[firstContribution].value).plus(actual.minus(displayed)).toFixed();
  }
  return {actual: actual.toFixed(), evidence};
}
