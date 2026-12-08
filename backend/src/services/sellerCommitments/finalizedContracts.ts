import { amountInToman } from './money';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { buildSalesReportContractWhere } from '../salesReportingService';
import { readPersistedPartnerEvents } from '../partnerSales/events/persisted';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import type { BatchEvidenceContext, CommitmentEvidence, CommitmentEvidenceContext } from './types';

const finality = Prisma.sql`"entityType" = 'SalesContract'
  AND action IN ('COMMERCIAL_SALES_APPROVED', 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', 'COMMERCIAL_CUSTOMER_DIGITAL_ACCEPTED')
  AND "afterState"->>'status' = 'SIGNED' AND "afterState"->>'commercialFlowVersion' = '1'
  AND "afterState"->>'commercialRevision' = "afterState"->>'salesApprovalRevision'
  AND "afterState"->>'commercialRevision' = "afterState"->>'customerAcceptanceRevision'`;

type FinalityFact = {
  sellerId: string; id: string; contractId: string; occurredAt: Date; amount: string | null;
  currency: string | null; reference: string; customerId: string | null;
};
export type CommercialFinalityFact = FinalityFact & {
  source: NonNullable<CommitmentEvidence['source']>;
  saleKind: 'ORDINARY' | 'PARTNER';
  contractData?: Prisma.JsonValue;
  certifiedCommercialQuantities?: Prisma.JsonValue;
  partnerRevision?: {caseId: string; revision: number; integrityHash: string};
};

async function ordinaryFinality({db, month, sellerIds, access}: BatchEvidenceContext, includeSnapshot: boolean): Promise<CommercialFinalityFact[]> {
  // The approval writer records a full frozen contract in its transaction. Select the first final
  // revision across all months before attributing it, even after an edit or a reassignment.
  const facts = await db.$queryRaw<Array<FinalityFact & Pick<CommercialFinalityFact, 'contractData' | 'certifiedCommercialQuantities'>>>`
    WITH candidates AS (
      SELECT DISTINCT "contractId" FROM accounting_audit_logs
      WHERE ${finality} AND "createdAt" >= ${month.start} AND "createdAt" < ${month.end}
        AND "afterState"->>'responsibleSellerId' IN (${Prisma.join(sellerIds)})
    )
    SELECT first.id, candidates."contractId", first."createdAt" AS "occurredAt",
      first."afterState"->>'totalAmount' AS amount, first."afterState"->>'currency' AS currency,
      first."afterState"->>'contractNumber' AS reference, first."afterState"->>'responsibleSellerId' AS "sellerId",
      first."afterState"->>'customerId' AS "customerId"
      ${includeSnapshot ? Prisma.sql`, first."afterState"->'contractData' AS "contractData",
        first."afterState"->'certifiedCommercialQuantities' AS "certifiedCommercialQuantities"` : Prisma.empty}
    FROM candidates CROSS JOIN LATERAL (
      SELECT id, "createdAt", "afterState" FROM accounting_audit_logs
      WHERE "contractId" = candidates."contractId" AND ${finality}
      ORDER BY "createdAt", id LIMIT 1
    ) first
    WHERE first."createdAt" >= ${month.start} AND first."createdAt" < ${month.end}
      AND first."afterState"->>'responsibleSellerId' IN (${Prisma.join(sellerIds)})`;
  if (!facts.length) return [];
  const visible = await db.salesContract.findMany({
    where: {AND: [buildSalesReportContractWhere(access, {sellerId: sellerIds[0]}), {
      id: {in: facts.map(row => row.contractId)}, partnerKind: null, partnerCaseId: null,
    }]}, select: {id: true},
  });
  const ids = new Set(visible.map(contract => contract.id));
  return facts.filter(row => ids.has(row.contractId)).map(row => ({
    ...row, saleKind: 'ORDINARY', source: {kind: 'contract', contractId: row.contractId},
  }));
}

async function partnerFinality({db, month, sellerIds, access}: BatchEvidenceContext): Promise<CommercialFinalityFact[]> {
  const rows = await db.partnerSaleCase.findMany({
    where: {committedAt: {gte: month.start, lt: month.end}, customerContract: {is: buildSalesReportContractWhere(access, {sellerId: sellerIds[0]})},
      commitmentEvent: {is: {type: 'CASE_COMMITTED', OR: sellerIds.map(sellerId => ({evidence: {path: ['publicEvent','salesCreditOwnerId'], equals: sellerId}}))}}},
    select: {id: true, caseNumber: true, customerId: true, internalRecordId: true, committedAt: true, customerContractId: true,
      internalRecord: {select: {recordNumber: true}},
      commitmentEvent: {select: {id: true, type: true, caseRevision: true, integrityHash: true, evidence: true}}},
  });
  const evidence: CommercialFinalityFact[] = [];
  for (const row of rows) {
    if (!row.internalRecordId || !row.internalRecord || !row.commitmentEvent || !row.committedAt || !row.customerContractId) continue;
    const permission = await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId: row.id, correlationId: randomUUID()});
    if (!permission.ok) continue;
    const [fact] = readPersistedPartnerEvents({id: row.id, internalRecordId: row.internalRecordId}, [row.commitmentEvent]);
    if (fact?.type !== 'CASE_COMMITTED' || !sellerIds.includes(fact.salesCreditOwnerId)) continue;
    evidence.push({sellerId: fact.salesCreditOwnerId, id: fact.eventId, occurredAt: row.committedAt,
      contractId: row.customerContractId, customerId: row.customerId, saleKind: 'PARTNER', reference: row.internalRecord.recordNumber,
      source: {kind: 'contract', caseId: row.id, caseNumber: row.caseNumber}, partnerRevision: fact.owner,
      amount: fact.sabalanNetAmount.amount, currency: fact.sabalanNetAmount.currency});
  }
  return evidence;
}

export async function commercialFinalityFacts(context: CommitmentEvidenceContext,
  options: {saleKind?: string; includeSnapshot?: boolean} = {}) {
  const scoped = {...context, sellerIds: [context.sellerId]};
  const profile = await context.db.partnerProfile.findUnique({where: {userId: context.access.userId}, select: {id: true}});
  const ordinary = !profile && options.saleKind !== 'PARTNER' ? await ordinaryFinality(scoped, options.includeSnapshot ?? false) : [];
  const partner = options.saleKind !== 'ORDINARY' ? await partnerFinality(scoped) : [];
  return ordinary.concat(partner);
}

export async function finalizedContractsBySeller(context: BatchEvidenceContext) {
  const {sellerIds, access} = context;
  const grouped = new Map<string, CommitmentEvidence[]>(sellerIds.map(id => [id, []]));
  if (!sellerIds.length) return grouped;
  const profile = await context.db.partnerProfile.findUnique({where: {userId: access.userId}, select: {id: true}});
  // Department managers may also read ordinary contracts personally assigned to them outside their
  // department. Their own evidence has a different contract predicate from every other comparison row.
  const groups = !access.canCompany && access.canManage && sellerIds.includes(access.userId)
    ? [[access.userId], sellerIds.filter(id => id !== access.userId)] : [sellerIds];
  for (const ids of groups.filter(group => group.length)) {
    const sharedScope = {...context, sellerIds: ids};
    const ordinary = profile ? [] : await ordinaryFinality(sharedScope, false);
    const partner = await partnerFinality(sharedScope);
    for (const {sellerId, id, occurredAt, reference, source, amount, currency} of [...ordinary, ...partner]) {
      const amountToman = amount !== null && currency && amountInToman(amount, currency);
      if (amountToman) grouped.get(sellerId)!.push({id, occurredAt, reference, source, amountToman});
    }
  }
  return grouped;
}

export async function finalizedContracts(context: CommitmentEvidenceContext) {
  const evidence = await finalizedContractsBySeller({...context, sellerIds: [context.sellerId]});
  return evidence.get(context.sellerId)!;
}
