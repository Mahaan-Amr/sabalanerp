import { Prisma } from '@prisma/client';
import { buildSalesReportContractWhere } from '../salesReportingService';
import { readSellerInvoiceLines } from './dispatchInvoiceLines';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

const document = {id: true, number: true, loadingId: true, sourceHash: true, snapshot: true, voidReason: true} as const;

export async function issuedInvoices(context: CommitmentEvidenceContext): Promise<CommitmentEvidence[]> {
  const {db, access, sellerId} = context;
  const reportScope = buildSalesReportContractWhere(access, {sellerId});
  const ordinary = await db.salesContract.findMany({
    where: {AND: [reportScope, {partnerCaseId: null, partnerKind: null, OR: [
      {realizedSellerId: sellerId}, {reportingEvents: {some: {eventType: 'REALIZED', sellerId}}},
    ]}]}, select: {id: true},
  });
  // Restrict the large frozen snapshots fetched for a comparison row. Exact attribution and case access are checked per line below.
  const deliveries: Prisma.LogisticsLoadingWhereInput = {OR: [
    {canonicalAllocationRevisions: {some: {OR: [
      {lines: {some: {sourceContractId: {in: ordinary.map(contract => contract.id)}}}},
      {commercialPricing: {is: {sellerId}}},
    ]}}},
    {partnerCase: {is: {customerContract: {is: reportScope}, OR: [
      {customerContract: {is: {realizedSellerId: sellerId}}},
      {commitmentEvent: {is: {type: 'CASE_COMMITTED', evidence: {path: ['publicEvent','salesCreditOwnerId'], equals: sellerId}}}},
    ]}}},
  ]};
  const invoices = await db.salesDispatchInvoice.findMany({
    where: {issuedAt: {gte: context.month.start, lt: context.month.end}, loading: deliveries},
    select: {...document, issuedAt: true, voidedAt: true, replaces: {select: document}, replacement: {select: document}},
  });
  const result: CommitmentEvidence[] = [];
  for (const invoice of invoices) {
    const lines = await readSellerInvoiceLines(context, invoice);
    if (!lines.length) continue;
    const history: string[] = [];
    if (invoice.voidedAt) history.push('باطل شده', invoice.voidReason ?? '');
    const {replacement, replaces} = invoice;
    if (replacement && (await readSellerInvoiceLines(context, replacement)).length)
      history.push('فاکتور جایگزین ' + replacement.number);
    if (replaces && (await readSellerInvoiceLines(context, replaces)).length)
      history.push('جایگزین فاکتور ' + replaces.number, replaces.voidReason ?? '');
    for (const {line, amountToman} of lines) {
      const note = ['قرارداد ' + line.contractNumber, line.label, ...history];
      if (invoice.voidedAt) note.push('مبلغ پیش از ابطال ' + amountToman.toFixed() + ' تومان');
      result.push({id: invoice.id + '/' + line.key, reference: invoice.number.toString(), occurredAt: invoice.issuedAt,
        amountToman: invoice.voidedAt ? new Prisma.Decimal(0) : amountToman, note: note.filter(Boolean).join(' · ')});
    }
  }
  return result;
}
