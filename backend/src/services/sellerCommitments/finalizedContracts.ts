import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { buildSalesReportContractWhere } from '../salesReportingService';
import { readPersistedPartnerEvents } from '../partnerSales/events/persisted';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { CommitmentEvidence, CommitmentEvidenceContext } from './types';

const finality = Prisma.sql`"entityType" = 'SalesContract'
  AND action IN ('COMMERCIAL_SALES_APPROVED', 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', 'COMMERCIAL_CUSTOMER_DIGITAL_ACCEPTED')
  AND "afterState"->>'status' = 'SIGNED' AND "afterState"->>'commercialFlowVersion' = '1'
  AND "afterState"->>'commercialRevision' = "afterState"->>'salesApprovalRevision'
  AND "afterState"->>'commercialRevision' = "afterState"->>'customerAcceptanceRevision'`;

type FinalityFact = {id: string; contractId: string; occurredAt: Date; amount: string; currency: string; reference: string};

async function ordinaryFinality({db, month, sellerId, access}: CommitmentEvidenceContext): Promise<CommitmentEvidence[]> {
  // The approval writer records a full frozen contract in its transaction. Select the first final
  // revision across all months before attributing it, even after an edit or a reassignment.
  const facts = await db.$queryRaw<FinalityFact[]>`
    WITH candidates AS (
      SELECT DISTINCT "contractId" FROM accounting_audit_logs
      WHERE ${finality} AND "createdAt" >= ${month.start} AND "createdAt" < ${month.end}
        AND "afterState"->>'responsibleSellerId' = ${sellerId}
    )
    SELECT first.id, candidates."contractId", first."createdAt" AS "occurredAt",
      first."afterState"->>'totalAmount' AS amount, first."afterState"->>'currency' AS currency,
      first."afterState"->>'contractNumber' AS reference
    FROM candidates CROSS JOIN LATERAL (
      SELECT id, "createdAt", "afterState" FROM accounting_audit_logs
      WHERE "contractId" = candidates."contractId" AND ${finality}
      ORDER BY "createdAt", id LIMIT 1
    ) first
    WHERE first."createdAt" >= ${month.start} AND first."createdAt" < ${month.end}
      AND first."afterState"->>'responsibleSellerId' = ${sellerId}
      AND first."afterState"->>'totalAmount' IS NOT NULL`;
  if (!facts.length) return [];
  const visible = await db.salesContract.findMany({
    where: {AND: [buildSalesReportContractWhere(access, {sellerId}), {
      id: {in: facts.map(row => row.contractId)}, partnerKind: null, partnerCaseId: null,
    }]}, select: {id: true},
  });
  const ids = new Set(visible.map(contract => contract.id));
  return facts.filter(row => ids.has(row.contractId)).flatMap(row => {
    const unit = row.currency?.trim();
    if (!['IRR', 'IRT', 'ریال', 'تومان'].includes(unit)) return [];
    const amount = new Prisma.Decimal(row.amount);
    return [{id: row.id, occurredAt: row.occurredAt, reference: row.reference,
      amountToman: ['IRR', 'ریال'].includes(unit) ? amount.div(10) : amount}];
  });
}

async function partnerFinality({db, month, sellerId, access}: CommitmentEvidenceContext): Promise<CommitmentEvidence[]> {
  const rows = await db.partnerSaleCase.findMany({
    where: {committedAt: {gte: month.start, lt: month.end}, customerContract: {is: buildSalesReportContractWhere(access, {sellerId})},
      commitmentEvent: {is: {type: 'CASE_COMMITTED', evidence: {path: ['publicEvent','salesCreditOwnerId'], equals: sellerId}}}},
    select: {id: true, internalRecordId: true, committedAt: true, internalRecord: {select: {recordNumber: true}},
      commitmentEvent: {select: {id: true, type: true, caseRevision: true, integrityHash: true, evidence: true}}},
  });
  const evidence: CommitmentEvidence[] = [];
  for (const row of rows) {
    if (!row.internalRecordId || !row.internalRecord || !row.commitmentEvent || !row.committedAt) continue;
    const permission = await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId: row.id, correlationId: randomUUID()});
    if (!permission.ok) continue;
    const [fact] = readPersistedPartnerEvents({id: row.id, internalRecordId: row.internalRecordId}, [row.commitmentEvent]);
    if (fact?.type !== 'CASE_COMMITTED' || fact.salesCreditOwnerId !== sellerId) continue;
    const amount = new Prisma.Decimal(fact.sabalanNetAmount.amount);
    evidence.push({id: fact.eventId, occurredAt: row.committedAt, reference: row.internalRecord.recordNumber,
      amountToman: fact.sabalanNetAmount.currency === 'IRR' ? amount.div(10) : amount});
  }
  return evidence;
}

export async function finalizedContracts(context: CommitmentEvidenceContext) {
  const profile = await context.db.partnerProfile.findUnique({where: {userId: context.access.userId}, select: {id: true}});
  const ordinary = profile ? [] : await ordinaryFinality(context);
  return ordinary.concat(await partnerFinality(context));
}
