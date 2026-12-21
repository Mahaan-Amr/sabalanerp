import { Prisma } from '@prisma/client';
import { readSellerInvoiceLines, sellerDispatchLoadings } from './dispatchInvoiceLines';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

const document = {id: true, number: true, loadingId: true, sourceHash: true, snapshot: true, voidReason: true} as const;

export async function issuedInvoices(context: CommitmentEvidenceContext): Promise<CommitmentEvidence[]> {
  const {db} = context;
  const deliveries = await sellerDispatchLoadings(context);
  const invoices = await db.salesDispatchInvoice.findMany({
    where: {issuedAt: {gte: context.month.start, lt: context.month.end}, loading: deliveries},
    select: {...document, issuedAt: true, voidedAt: true, replaces: {select: document}, replacement: {select: document},
      splitFrom: {select: document}, splitInvoices: {select: document}},
  });
  const result: CommitmentEvidence[] = [];
  for (const invoice of invoices) {
    const lines = await readSellerInvoiceLines(context, invoice);
    if (!lines.length) continue;
    const history: string[] = [];
    if (invoice.voidedAt) history.push('باطل شده', invoice.voidReason ?? '');
    const replaces = invoice.replaces ?? invoice.splitFrom;
    for (const replacement of invoice.replacement ? [invoice.replacement] : invoice.splitInvoices) {
      if ((await readSellerInvoiceLines(context, replacement)).length)
        history.push('فاکتور جایگزین ' + replacement.number);
    }
    if (replaces && (await readSellerInvoiceLines(context, replaces)).length)
      history.push('جایگزین فاکتور ' + replaces.number, replaces.voidReason ?? '');
    for (const {line, amountToman, contractId, partnerCaseNumber} of lines) {
      const note = ['قرارداد ' + line.contractNumber, line.label, ...history];
      if (invoice.voidedAt) note.push('مبلغ پیش از ابطال ' + amountToman.toFixed() + ' تومان');
      result.push({id: invoice.id + '/' + line.key, reference: invoice.number.toString(), occurredAt: invoice.issuedAt,
        source: {kind: 'invoice', loadingId: invoice.loadingId, invoiceId: invoice.id, contractId,
          contractNumber: line.contractNumber, caseNumber: partnerCaseNumber, summary: invoice.voidedAt ? 'فاکتور باطل شده' : 'فاکتور صادرشده'},
        amountToman: invoice.voidedAt ? new Prisma.Decimal(0) : amountToman, note: note.filter(Boolean).join(' · ')});
    }
  }
  return result;
}
