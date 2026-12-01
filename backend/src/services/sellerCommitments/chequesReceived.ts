import type { AccountingPaymentStatus } from '@prisma/client';
import { buildSalesReportContractWhere } from '../salesReportingService';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

async function registeredCheques({db, month}: CommitmentEvidenceContext, payments: AccountingPaymentStatus[], references: Map<string, string>) {
  if (!payments.length) return [];
  const registrations = await db.accountingAuditLog.findMany({where: {action: 'REGISTER_RECEIPT', entityType: 'AccountingPaymentStatus',
    entityId: {in: payments.map(payment => payment.id)}}, select: {entityId: true, afterState: true}});
  const sources = new Map(registrations.map(row => [row.entityId, row.afterState]));
  const rows: CommitmentEvidence[] = [];
  for (const payment of payments) {
    const source = sources.get(payment.id);
    if (!source || typeof source !== 'object' || Array.isArray(source) || source.id !== payment.id || source.method !== 'CHECK' ||
      source.checkStatus !== 'RECEIVED' || source.status !== 'RECEIVED' || source.contractId !== payment.contractId ||
      source.receivableId !== payment.receivableId || source.currency !== payment.currency || typeof source.amount !== 'string' ||
      !payment.amount.eq(source.amount) || !payment.amount.gt(0)) continue;
    const instant = source.handoverDate ?? source.occurredAt;
    if (typeof instant !== 'string') continue;
    const occurredAt = new Date(instant);
    if (!(occurredAt >= month.start && occurredAt < month.end)) continue;
    const currency = payment.currency.trim();
    if (!['IRR', 'IRT', 'ریال', 'تومان'].includes(currency)) continue;
    const instrument = typeof source.checkNumber === 'string' && source.checkNumber.trim() || payment.id;
    rows.push({id: payment.id, occurredAt, reference: references.get(payment.id)!,
      amountToman: ['IRR', 'ریال'].includes(currency) ? payment.amount.div(10) : payment.amount,
      note: 'چک ' + instrument + (payment.checkStatus === 'BOUNCED' ? '، عدم پرداخت' : '')});
  }
  return rows;
}

export async function chequesReceived(context: CommitmentEvidenceContext) {
  const {db, access, sellerId} = context;
  const partnerActor = await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  if (partnerActor) return [];
  const contracts = await db.salesContract.findMany({where: {AND: [buildSalesReportContractWhere(access, {sellerId}),
    {realizedSellerId: sellerId, partnerKind: null, partnerCaseId: null}]}, select: {id: true, contractNumber: true}});
  const numbers = new Map(contracts.map(contract => [contract.id, contract.contractNumber]));
  const payments = await db.accountingPaymentStatus.findMany({where: {method: 'CHECK', contractId: {in: [...numbers.keys()]}}});
  return registeredCheques(context, payments, new Map(payments.map(payment => [payment.id, numbers.get(payment.contractId!)!])));
}
