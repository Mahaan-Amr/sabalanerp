import { Prisma, type AccountingPaymentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { readPartnerInvoiceSource } from '../partnerSales/accounting/invoiceSource';
import { assertPartnerAccountingWitnesses, readPartnerReceivableEvidence } from '../partnerSales/accounting/receivableEvidence';
import { buildSalesReportContractWhere } from '../salesReportingService';
import { commitmentContractScope } from '../sellerCommitments/contractScope';
import { amountInToman, CommitmentDecimal } from '../sellerCommitments/money';
import { treasuryPaymentIds } from '../sellerCommitments/treasuryCollections';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';
import type { GoalMetricResult } from './metrics';
import { currentTreasuryShares, postedCommercialObligations } from './treasuryObligations';

type Obligation = {contractId: string; dueAt: Date; due: Prisma.Decimal; collected: Prisma.Decimal};
const zero = () => new CommitmentDecimal(0);
const unavailable: GoalMetricResult = {actual: null, evidence: []};

function datedCollection(payment: AccountingPaymentStatus, end: Date) {
  const metadata = payment.metadata as {collectionMovements?: unknown} | null;
  const cheque = payment.method === 'CHECK';
  if (!cheque && !['CASH', 'BANK_TRANSFER', 'CARD'].includes(payment.method)) {
    return payment.status === 'EXPECTED' ? zero() : null;
  }
  if (payment.status === 'DISPUTED') return null;
  const movements = metadata?.collectionMovements;
  if (!Array.isArray(movements)) {
    const pending = payment.status === 'EXPECTED' || (cheque && ['PENDING_HANDOVER', 'RECEIVED', 'DEPOSITED'].includes(payment.checkStatus ?? ''));
    return pending ? zero() : null;
  }
  let all = zero();
  let collected = zero();
  let previousInstant = -Infinity;
  for (const movement of movements) {
    const occurred = typeof movement?.effectiveAt === 'string' ? Date.parse(movement.effectiveAt) : NaN;
    const positive = movement?.kind === (cheque ? 'CHECK_CLEARED' : 'RECEIVED');
    const negative = movement?.kind === 'REVERSED' || (cheque && ['CHECK_BOUNCED','CHECK_RETURNED'].includes(movement?.kind));
    if (!Number.isFinite(occurred) || occurred < previousInstant || (!positive && !negative) ||
      (movement.confidence !== undefined && movement.confidence !== 'authoritative') ||
      typeof movement.amount !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(movement.amount)) return null;
    const amount = new CommitmentDecimal(movement.amount);
    if (positive ? !amount.gt(0) : !amount.lt(0)) return null;
    all = all.plus(amount);
    if (all.isNegative() || all.gt(payment.amount)) return null;
    if (occurred < end.getTime()) collected = collected.plus(amount);
    previousInstant = occurred;
  }
  const currentlyCollected = cheque ? payment.checkStatus === 'CLEARED' : ['RECEIVED','RECONCILED'].includes(payment.status);
  if (currentlyCollected ? !all.eq(payment.amount) : !all.isZero()) return null;
  const inToman = amountInToman(collected, payment.currency);
  return inToman?.times(10) ?? null;
}

async function realizedContracts(context: CommitmentEvidenceContext, saleKind?: string) {
  const {db, access, sellerId} = context;
  const profile = await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  const ordinaryIds: string[] = [];
  const cases = new Map<string, {caseId: string; contractId: string}>();
  if (!profile && saleKind !== 'PARTNER') {
    const ordinary = await db.salesContract.findMany({where: {AND: [await commitmentContractScope(context), {
      partnerKind: null, partnerCaseId: null, OR: [{realizedSellerId: sellerId}, {realizedSellerId: null,
        reportingEvents: {some: {eventType: 'REALIZED', sellerId}}}],
    }]}, select: {id: true, realizedSellerId: true, reportingEvents: {where: {eventType: 'REALIZED', sellerId}, select: {sourceKey: true}}}});
    ordinaryIds.push(...ordinary.filter(row => row.realizedSellerId === sellerId ||
      row.reportingEvents.some(event => event.sourceKey === 'realized:' + row.id)).map(row => row.id));
  }
  if (saleKind !== 'ORDINARY') {
    const partner = await db.partnerSaleCase.findMany({where: {internalRecordId: {not: null},
      customerContract: {is: {AND: [buildSalesReportContractWhere(access, {sellerId}), {realizedSellerId: sellerId, partnerKind: 'PARTNER_CUSTOMER'}]}}},
      select: {id: true, internalRecordId: true, customerContractId: true}});
    for (const row of partner) {
      if (!row.internalRecordId || !row.customerContractId) continue;
      const permission = await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId: row.id, correlationId: randomUUID()});
      if (permission.ok) cases.set(row.internalRecordId, {caseId: row.id, contractId: row.customerContractId});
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

export async function collectionRate(context: CommitmentEvidenceContext, saleKind?: string): Promise<GoalMetricResult> {
  const sources = await realizedContracts(context, saleKind);
  const recorded = await recordedObligations(context, sources);
  if (!recorded) return unavailable;
  const posted = await postedCommercialObligations(context, [...sources.ordinaryIds, ...[...sources.cases.values()].map(row => row.contractId)]);
  const contractsWithRecordedObligations = new Set(recorded.obligations.map(item => item.contractId));
  // Coexisting balances for the same contract need an explicit migration identity before they can be combined.
  if (posted.some(item => contractsWithRecordedObligations.has(item.contractId))) return unavailable;
  const linkedReceipts = posted.length ? await treasuryPaymentIds(context.db, recorded.receiptIds) : new Set<string>();
  const shares = await currentTreasuryShares(context, posted);
  if (!shares || shares.sharedLegacySources.some(id => linkedReceipts.has(id))) return unavailable;
  const items = [...recorded.obligations];
  for (const item of posted) {
    const collected = shares.byOpenItem.get(item.id) ?? zero();
    if (collected.isNegative() || collected.gt(item.due)) return unavailable;
    items.push({...item, collected});
  }
  const denominator = items.reduce((sum, item) => sum.plus(item.due), zero());
  if (!denominator.gt(0)) return unavailable;
  const numerator = items.reduce((sum, item) => sum.plus(item.collected), zero());
  const actual = numerator.times(100).div(denominator).toDecimalPlaces(2);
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
