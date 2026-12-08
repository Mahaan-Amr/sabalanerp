import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PARTNER_INTERNAL_ACCOUNTING_SOURCE } from '../partnerSales/accounting/source';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { selectAccountingRegisteredRecord } from '../salesReportingService';
import { commitmentContractScope } from '../sellerCommitments/contractScope';
import { amountInToman } from '../sellerCommitments/money';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';

const ordinary = {partnerKind: null, partnerCaseId: null};
const partner = {partnerKind: 'PARTNER_CUSTOMER', partnerCaseId: {not: null}} as const;
const unavailableForOrdinary = (db: Prisma.TransactionClient, userId: string) =>
  db.partnerProfile.findUnique({where: {userId}, select: {id: true}});

export async function createdOrdinaryContracts(context: CommitmentEvidenceContext) {
  const {db, access, sellerId, month} = context;
  if (await unavailableForOrdinary(db, access.userId)) return null;
  const contracts = await db.salesContract.findMany({
    where: {AND: [await commitmentContractScope(context), ordinary, {
      createdBy: sellerId, createdAt: {gte: month.start, lt: month.end},
    }]},
    select: {createdAt: true},
  });
  return contracts.map(contract => ({occurredAt: contract.createdAt, reference: 'ثبت قرارداد فروش عادی', value: '1'}));
}

export async function accountingRegistrations(context: CommitmentEvidenceContext, saleKind: string | undefined, countOnly: boolean) {
  const {db, access, sellerId, month} = context;
  const isPartner = Boolean(await unavailableForOrdinary(db, access.userId));
  const partitions: Prisma.SalesContractWhereInput[] = [];
  if (!isPartner && saleKind !== 'PARTNER') partitions.push(ordinary);
  if (saleKind !== 'ORDINARY') partitions.push(partner);
  if (!partitions.length) return null;

  const contracts = await db.salesContract.findMany({
    where: {AND: [await commitmentContractScope(context), {realizedSellerId: sellerId, OR: partitions}]},
    select: {id: true, partnerCaseId: true, partnerCase: {select: {customerContractId: true, internalRecordId: true}}},
  });
  const ordinaryIds: string[] = [];
  const authorizedInternalRecords: string[] = [];
  for (const contract of contracts) {
    if (!contract.partnerCaseId) {
      ordinaryIds.push(contract.id);
      continue;
    }
    if (contract.partnerCase?.customerContractId !== contract.id || !contract.partnerCase.internalRecordId) continue;
    const read = await authorizePartnerSalesCaseRead(db, {
      actorId: access.userId, caseId: contract.partnerCaseId, correlationId: randomUUID(),
    });
    if (read.ok) authorizedInternalRecords.push(contract.partnerCase.internalRecordId);
  }
  if (!ordinaryIds.length && !authorizedInternalRecords.length) return [];
  const records = await db.accountingFinancialRecord.findMany({
    where: {
      kind: 'INVOICE_CANDIDATE',
      status: {in: ['ISSUED', 'POSTED']}, financiallyApprovedAt: {not: null},
      OR: [
        {contractId: {in: ordinaryIds}, sourceKind: {not: PARTNER_INTERNAL_ACCOUNTING_SOURCE}},
        {sourceKind: PARTNER_INTERNAL_ACCOUNTING_SOURCE, sourceId: {in: authorizedInternalRecords}},
      ],
    },
    select: {id: true, contractId: true, sourceKind: true, sourceId: true, kind: true, status: true,
      amount: true, currency: true, metadata: true, financiallyApprovedAt: true},
  });
  const byOwner = new Map<string, typeof records>();
  const byId = new Map(records.map(row => [row.id, row]));
  for (const row of records) {
    const owner = row.sourceKind === PARTNER_INTERNAL_ACCOUNTING_SOURCE ? 'partner:' + row.sourceId : 'ordinary:' + row.contractId;
    const list = byOwner.get(owner);
    if (list) list.push(row);
    else byOwner.set(owner, [row]);
  }
  const rows: Array<{occurredAt: Date; reference: string; value: string; note?: string}> = [];
  for (const candidates of byOwner.values()) {
    // Choose the latest valid approval before testing its date, including out-of-window replacements.
    const selected = selectAccountingRegisteredRecord(candidates);
    const row = selected.record && byId.get(selected.record.id);
    if (!row?.financiallyApprovedAt || row.financiallyApprovedAt < month.start || row.financiallyApprovedAt >= month.end) continue;
    const value = countOnly ? '1' : amountInToman(row.amount, row.currency)?.toFixed();
    if (value === undefined) return null;
    rows.push({occurredAt: row.financiallyApprovedAt, reference: 'ثبت معتبر حسابداری', value,
      note: selected.hasConflict ? 'چند تأیید مالی معتبر وجود دارد. آخرین تأیید محاسبه شده است.' : undefined});
  }
  return rows;
}
