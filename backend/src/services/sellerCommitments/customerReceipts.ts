import { amountInToman } from './money';
import { partnerReceipts } from './partnerReceipts';
import { treasuryCheques } from './treasuryCheques';
import { treasuryCollections, treasuryPaymentIds } from './treasuryCollections';
import { Prisma, type AccountingPaymentStatus } from '@prisma/client';
import { commitmentContractScope } from './contractScope';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

function object(value: Prisma.JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

async function registeredReceipts(context: CommitmentEvidenceContext, payments: AccountingPaymentStatus[], references: Map<string,string>, cases?: Map<string,{caseId: string; caseNumber: string}>) {
  const {db, month} = context;
  if (!payments.length) return [];
  const ids = payments.map(payment => payment.id);
  // A schedule's handover transition retains EXPECTED on the payment row. Its dated, audited
  // transition from pending custody supplies the same fact as an initial cheque registration.
  const registrations = await db.$queryRaw<{entityId: string; afterState: Prisma.JsonValue; instant: string}[]>`
    SELECT fact.* FROM (
      SELECT DISTINCT ON ("entityId") "entityId", "afterState",
        CASE WHEN action = 'REGISTER_RECEIPT' AND "afterState"->>'method' = 'CHECK'
          THEN COALESCE("afterState"->>'handoverDate', "afterState"->>'occurredAt') ELSE "afterState"->>'occurredAt' END AS instant
      FROM accounting_audit_logs WHERE "entityType" = 'AccountingPaymentStatus' AND "entityId" = ANY(${ids}::text[])
        AND "afterState"->>'id' = "entityId" AND (
          (action = 'REGISTER_RECEIPT' AND "afterState"->>'status' = 'RECEIVED')
          OR (action = 'UPDATE_CHECK_STATUS' AND "beforeState"->>'id' = "entityId" AND "beforeState"->>'method' = 'CHECK'
            AND "beforeState"->>'checkStatus' = 'PENDING_HANDOVER' AND "afterState"->>'method' = 'CHECK'
            AND "afterState"->>'checkStatus' = 'RECEIVED'))
      ORDER BY "entityId", "createdAt", id
    ) fact WHERE instant >= ${month.start.toISOString()} AND instant < ${month.end.toISOString()}`;
  const sources = new Map(registrations.map(log => [log.entityId, {source: object(log.afterState), instant: log.instant}]));
  const linked = await treasuryPaymentIds(db, payments.map(payment => payment.id));
  const result: CommitmentEvidence[] = [];
  for (const payment of payments) {
    if (linked.has(payment.id)) continue;
    const registration = sources.get(payment.id);
    const source = registration?.source;
    if (!source || source.id !== payment.id || source.method !== payment.method || source.currency !== payment.currency ||
        source.contractId !== payment.contractId || source.receivableId !== payment.receivableId ||
        typeof source.amount !== 'string' || !payment.amount.eq(source.amount) || typeof source.occurredAt !== 'string') continue;
    const cheque = payment.method === 'CHECK';
    if (cheque && source.checkStatus !== 'RECEIVED') continue;
    const occurredAt = new Date(registration.instant);
    const value = amountInToman(payment.amount, payment.currency);
    const reference = references.get(payment.id);
    if (reference && value?.gt(0) && occurredAt >= month.start && occurredAt < month.end) {
      const instrument = typeof source.checkNumber === 'string' && source.checkNumber.trim() || payment.id;
      const note = cheque ? 'چک ' + instrument + (payment.checkStatus === 'BOUNCED' ? '، عدم پرداخت' : '')
        : (payment.method === 'CARD' ? 'رسید کارت‌خوان ' : 'رسید واریز بانکی ') + payment.id;
      result.push({id: payment.id, occurredAt, amountToman: value, reference, note, source: {kind: 'payment',
        contractId: payment.contractId ?? undefined, contractNumber: payment.contractId ? reference : undefined, ...cases?.get(payment.id),
        summary: cheque ? (payment.checkStatus === 'BOUNCED' ? 'چک، عدم پرداخت' : 'چک') :
          (payment.method === 'CARD' ? 'رسید کارت‌خوان' : 'رسید واریز بانکی')}});
    }
  }
  return result;
}

async function customerReceipts(context: CommitmentEvidenceContext, instrument: 'BANK' | 'CHECK') {
  const {db, access, sellerId, month} = context;
  const partnerActor = await db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  // Cheque lifecycle changes overwrite occurredAt. Admission by month uses the immutable registration below.
  const where: Prisma.AccountingPaymentStatusWhereInput = instrument === 'CHECK'
    ? {method: 'CHECK'}
    : {method: {in: ['BANK_TRANSFER', 'CARD']}, status: {in: ['RECEIVED', 'RECONCILED']}, occurredAt: {gte: month.start, lt: month.end}};
  const partner = await partnerReceipts(context, {...where, contractId: null});
  const wholesale = await registeredReceipts(context, partner.payments, partner.references, partner.caseIds);
  if (partnerActor) return wholesale;
  const contracts = await db.salesContract.findMany({where: {AND: [await commitmentContractScope(context),
    {partnerKind: null, partnerCaseId: null, OR: [{realizedSellerId: sellerId}, {realizedSellerId: null,
      reportingEvents: {some: {eventType: 'REALIZED', sellerId}}}]}]}, select: {id: true, contractNumber: true, realizedSellerId: true,
      reportingEvents: {where: {eventType: 'REALIZED', sellerId}, select: {sourceKey: true}}}});
  const numbers = new Map(contracts.filter(contract => contract.realizedSellerId === sellerId ||
    contract.reportingEvents.some(event => event.sourceKey === 'realized:' + contract.id)).map(contract => [contract.id, contract.contractNumber]));
  const payments = await db.accountingPaymentStatus.findMany({where: {...where, contractId: {in: [...numbers.keys()]}}});
  const direct = await registeredReceipts(context, payments, new Map(payments.map(payment => [payment.id, numbers.get(payment.contractId!)!])));
  const treasury = instrument === 'CHECK' ? await treasuryCheques(context, numbers) : await treasuryCollections(context, numbers);
  return wholesale.concat(direct, treasury);
}

export const cashReceipts = (context: CommitmentEvidenceContext) => customerReceipts(context, 'BANK');
export const chequesReceived = (context: CommitmentEvidenceContext) => customerReceipts(context, 'CHECK');
