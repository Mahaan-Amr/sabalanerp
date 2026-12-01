import { partnerBankCollections } from './partnerBankCollections';
import { treasuryCollections, treasuryPaymentIds } from './treasuryCollections';
import { Prisma, type AccountingPaymentStatus } from '@prisma/client';
import { buildSalesReportContractWhere } from '../salesReportingService';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

function object(value: Prisma.JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function amountToman(amount: Prisma.Decimal, currency: string) {
  switch (currency.trim()) {
    case 'IRR': case 'ریال': return amount.div(10);
    case 'IRT': case 'تومان': return amount;
    default: return null;
  }
}

async function registeredReceipts(context: CommitmentEvidenceContext, payments: AccountingPaymentStatus[], references: Map<string,string>) {
  const {db, month} = context;
  if (!payments.length) return [];
  const registrations = await db.accountingAuditLog.findMany({where: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus',
    entityId: {in: payments.map(payment => payment.id)}}, select: {entityId: true, afterState: true}});
  const sources = new Map(registrations.map(log => [log.entityId, object(log.afterState)]));
  const linked = await treasuryPaymentIds(db, payments.map(payment => payment.id));
  const result: CommitmentEvidence[] = [];
  for (const payment of payments) {
    if (linked.has(payment.id)) continue;
    const source = sources.get(payment.id);
    if (!source || source.id !== payment.id || source.method !== payment.method || source.currency !== payment.currency ||
        source.status !== 'RECEIVED' || source.contractId !== payment.contractId || source.receivableId !== payment.receivableId ||
        typeof source.amount !== 'string' || !payment.amount.eq(source.amount) || typeof source.occurredAt !== 'string') continue;
    const occurredAt = new Date(source.occurredAt);
    const value = amountToman(payment.amount, payment.currency);
    const reference = references.get(payment.id);
    if (reference && value?.gt(0) && occurredAt >= month.start && occurredAt < month.end) {
      result.push({id: payment.id, occurredAt, amountToman: value, reference,
        note: (payment.method === 'CARD' ? 'رسید کارت‌خوان ' : 'رسید واریز بانکی ') + payment.id});
    }
  }
  return result;
}

export async function cashReceipts(context: CommitmentEvidenceContext) {
  const {db, access, sellerId, month} = context;
  const partnerActor = await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  const partner = await partnerBankCollections(context);
  const wholesale = await registeredReceipts(context, partner.payments, partner.references);
  if (partnerActor) return wholesale;
  const contracts = await db.salesContract.findMany({where: {AND: [buildSalesReportContractWhere(access, {sellerId}),
    {realizedSellerId: sellerId, partnerKind: null, partnerCaseId: null}]}, select: {id: true, contractNumber: true}});
  const numbers = new Map(contracts.map(contract => [contract.id, contract.contractNumber]));
  const payments = await db.accountingPaymentStatus.findMany({where: {contractId: {in: [...numbers.keys()]},
    method: {in: ['BANK_TRANSFER', 'CARD']}, status: {in: ['RECEIVED', 'RECONCILED']}, occurredAt: {gte: month.start, lt: month.end}}});
  const direct = await registeredReceipts(context, payments, new Map(payments.map(payment => [payment.id, numbers.get(payment.contractId!)!])));
  return wholesale.concat(direct).concat(await treasuryCollections(context, numbers));
}
