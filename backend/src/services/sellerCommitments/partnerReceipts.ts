import { randomUUID } from 'node:crypto';
import type { AccountingPaymentStatus, Prisma } from '@prisma/client';
import { authorizePartnerSalesCaseRead } from '../partnerSales/cases/contractDetail';
import { readPartnerInvoiceSource } from '../partnerSales/accounting/invoiceSource';
import { assertPartnerAccountingWitnesses, readPartnerReceivableEvidence } from '../partnerSales/accounting/receivableEvidence';
import { sumPartnerCollections } from '../partnerSales/accounting/collections';
import { buildSalesReportContractWhere } from '../salesReportingService';
import type { CommitmentEvidenceContext } from './types';

export async function partnerReceipts({db, sellerId, access}: CommitmentEvidenceContext, where: Prisma.AccountingPaymentStatusWhereInput, includeDatedChanges = false) {
  const cases = await db.partnerSaleCase.findMany({where: {internalRecordId: {not: null},
    customerContract: {is: {AND: [buildSalesReportContractWhere(access, {sellerId}), {realizedSellerId: sellerId, partnerKind: 'PARTNER_CUSTOMER'}]}}},
    select: {id: true, caseNumber: true, internalRecordId: true, internalRecord: {select: {recordNumber: true}}}});
  const sources = new Map(cases.map(row => [row.internalRecordId, row]));
  const payments: AccountingPaymentStatus[] = [];
  const references = new Map<string,string>();
  const caseIds = new Map<string,{caseId: string; caseNumber: string}>();
  if (!sources.size) return {payments, references, caseIds};
  const receivables = await db.accountingReceivable.findMany({where: {contractId: null, paymentStatuses: {some: where},
    invoiceRecord: {is: {sourceKind: 'PARTNER_INTERNAL_RECORD', sourceId: {in: cases.flatMap(c => c.internalRecordId ?? [])},
      status: {in: ['ISSUED','POSTED','VOIDED']}}}},
    include: {invoiceRecord: true, paymentStatuses: {where}}});
  const now = new Date();
  for (const receivable of receivables) {
    const invoice = receivable.invoiceRecord;
    const owner = sources.get(invoice?.sourceId ?? null);
    if (!invoice || !owner?.internalRecord) continue;
    const permission = await authorizePartnerSalesCaseRead(db, {actorId: access.userId, caseId: owner.id, correlationId: randomUUID()});
    if (!permission.ok) continue;
    const {preparation} = await readPartnerInvoiceSource(db, invoice, owner.id);
    readPartnerReceivableEvidence(receivable, preparation);
    for (const payment of receivable.paymentStatuses) {
      if (payment.contractId || payment.currency !== invoice.currency) continue;
      if (payment.method === 'CHECK') {
        assertPartnerAccountingWitnesses(payment.metadata, preparation);
      } else {
        const confirmed = sumPartnerCollections([payment], {currency: invoice.currency, asOf: now, cutoff: now, preparation});
        if (confirmed === null || (!includeDatedChanges && !payment.amount.eq(confirmed))) continue;
      }
      caseIds.set(payment.id, {caseId: owner.id, caseNumber: owner.caseNumber});
      references.set(payment.id, owner.internalRecord.recordNumber);
      payments.push(payment);
    }
  }
  return {payments, references, caseIds};
}
