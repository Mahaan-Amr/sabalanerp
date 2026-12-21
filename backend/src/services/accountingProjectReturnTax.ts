import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { FinanceContext, ReturnDocument } from './accountingProjectReturnFinance';
import type { ReturnGroup } from './projectReturnSettlement';
import type { deliverReturnWithin } from './projectReturnDelivery';
import { allocateOriginalReturnAmounts, calculateStoneReturnTaxProvenance } from './stoneReturnOriginalAmounts';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';
import { hashAccountingEvidence } from './accountingLedgerFoundation';

type Tx = Prisma.TransactionClient;
function block(): never {
  throw new StoneReturnAllocationError(409, 'برای ثبت مرجوعی، مرجع مالیاتی، بهای تمام‌شده و مقدار تحویل مستند را تطبیق دهید.');
}

export async function deriveReturnTax(tx: Tx, group: ReturnGroup, context: FinanceContext,
  delivery: Awaited<ReturnType<typeof deliverReturnWithin>>) {
  if (!group.referenceInvoiceId) return null;
  const original = await tx.accountingCommercialCustomerInvoice.findUnique({ where: { id: group.referenceInvoiceId } });
  if (!original?.taxInvoiceId || original.profileId !== group.profileId || original.contractId !== group.contractId ||
      original.referenceInvoiceId || original.status !== 'POSTED') return block();
  const sale = await tx.accountingTaxInvoice.findUnique({ where: { id: original.taxInvoiceId }, include: { lines: true } });
  const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: original.ledgerVoucherId } });
  if (!sale || sale.commercialInvoiceId !== original.id || sale.ledgerVoucherId !== original.ledgerVoucherId ||
      voucher?.status !== 'POSTED' || voucher.bookId !== context.bookId) return block();
  const withdrawn = (await tx.projectReturnCreditReversal.findMany()).map(row => row.creditInvoiceId);
  const lines: Array<Prisma.AccountingTaxInvoiceLineCreateWithoutTaxInvoiceInput & {
    allocationEvidence: { originalLineId: string };
  }> = [];
  let net = 0n, vat = 0n, cost = 0n;
  const totals = new Map<string, Prisma.Decimal>();
  for (const [index, row] of group.rows.entries()) {
    if (!('originalLineId' in row)) return block();
    const source = sale.lines.find(line => line.sourceLineId === row.originalLineId && line.productRowId === row.productRowId);
    const rate = (source?.allocationEvidence as Prisma.JsonObject)?.rateBasisPoints;
    if (!source || typeof rate !== 'number' || source.costRials.lte(0)) return block();
    let prior = totals.get(source.id) ?? (await tx.accountingReturnEvidenceConsumption.aggregate({
      where: { originalInvoiceId: original.id, originalLineId: row.originalLineId,
        creditInvoiceId: { notIn: withdrawn } }, _sum: { quantity: true },
    }))._sum.quantity ?? new Prisma.Decimal(0);
    const events = await tx.shipmentQuantityEvidence.findMany({ where: { id: { in: delivery[index].evidenceIds } } });
    if (!events.reduce((sum, e) => sum.plus(e.quantity), new Prisma.Decimal(0)).eq(row.quantity)) return block();
    for (const event of events) {
      if (event.dispatchEvidenceId !== row.dispatchEvidenceId || prior.plus(event.quantity).gt(source.quantity)) return block();
      const quantity = event.quantity.toFixed();
      const amounts = allocateOriginalReturnAmounts({ quantity: source.quantity.toFixed(), netRials: source.rawBaseAmount.toFixed(),
        taxRials: source.roundedTaxRials.toFixed(), costRials: source.costRials.toFixed() }, prior.toFixed(), quantity);
      const raw = calculateStoneReturnTaxProvenance({ quantity: source.quantity.toFixed(), rawBaseAmount: source.rawBaseAmount.toFixed(),
        recordedRawTaxAmount: source.rawTaxAmount.toFixed(), roundedTaxRials: source.roundedTaxRials.toFixed(),
        rateBasisPoints: rate, exempt: source.exempt }, prior.toFixed(), quantity);
      lines.push({ sourceLineId: event.id, productRowId: source.productRowId, quantity, costRials: amounts.costRials.toString(),
        taxRuleId: source.taxRuleId, taxRuleVersion: source.taxRuleVersion, citation: source.citation,
        rawBaseAmount: raw.rawBaseAmount, rawTaxAmount: raw.rawTaxAmount, roundedTaxRials: amounts.taxRials.toString(),
        exempt: source.exempt, allocationEvidence: { originalLineId: source.sourceLineId, originalTaxLineId: source.id,
          returnEvidenceId: event.id, rateBasisPoints: rate, returnRounding: raw.allocation } });
      net += amounts.netRials;
      vat += amounts.taxRials;
      cost += amounts.costRials;
      prior = prior.plus(quantity);
    }
    totals.set(source.id, prior);
  }
  return { original, net, vat, cost, lines, pending: false };
}

export async function issueReturnTax(tx: Tx, tax: NonNullable<Awaited<ReturnType<typeof deriveReturnTax>>>,
  voucherId: string, context: FinanceContext, hash: string) {
  const { original, net, vat, lines } = tax;
  const invoiceId = randomUUID(), taxInvoiceId = randomUUID();
  await tx.accountingTaxInvoice.create({ data: {
    id: taxInvoiceId, commercialInvoiceId: invoiceId, ledgerVoucherId: voucherId, internalSerial: 'tax-return-' + taxInvoiceId,
    referenceTaxInvoiceId: original.taxInvoiceId, documentKind: 'RETURN', protocolVersion: 'TAXPAYER-V1',
    netRials: net.toString(), taxRials: vat.toString(), status: 'QUEUED', issuedAt: context.documentDate, lines: { create: lines },
  } });
  await tx.accountingCommercialCustomerInvoice.create({ data: {
    id: invoiceId, profileId: original.profileId, referenceInvoiceId: original.id, contractId: original.contractId,
    contractVersion: original.contractVersion, number: 'PR-' + invoiceId, ledgerVoucherId: voucherId, taxInvoiceId,
    controlPolicyId: original.controlPolicyId, controlPolicyVersion: original.controlPolicyVersion, controlEvidenceType: 'PROJECT_RETURN',
    controlEvidenceId: lines.map(line => line.sourceLineId).join(','), controlEvidenceVersion: 1, controlEvidenceHash: hash,
    commandHash: hash, netRials: net.toString(), taxRials: vat.toString(), grossRials: (net + vat).toString(),
    issuedAt: context.documentDate, dueAt: context.documentDate, status: 'CREDIT_NOTE',
  } });
  await tx.accountingReturnEvidenceConsumption.createMany({ data: lines.map(line => ({
    evidenceId: line.sourceLineId, creditInvoiceId: invoiceId, originalInvoiceId: original.id,
    originalLineId: line.allocationEvidence.originalLineId, productRowId: line.productRowId, quantity: line.quantity,
  })) });
  const channel = await tx.accountingTaxSubmissionChannel.findFirst({ where: { legalEntityId: context.rule.legalEntityId,
    effectiveFrom: { lte: context.documentDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: context.documentDate } }],
    healthStatus: 'ACTIVE' }, orderBy: { effectiveFrom: 'desc' } });
  await tx.accountingTaxOutboxMessage.create({ data: { taxInvoiceId, channelId: channel?.id,
    payloadHash: hashAccountingEvidence({ taxInvoiceId, originalTaxInvoiceId: original.taxInvoiceId, netRials: net, taxRials: vat }),
    protocolVersion: 'TAXPAYER-V1', requestIdentity: 'tax-request-' + taxInvoiceId,
    status: channel ? 'PENDING' : 'NEEDS_CHANNEL', availableAt: context.documentDate } });
  return { invoiceId, taxInvoiceId };
}

// Tax documents already claimed by a worker or included in a VAT snapshot
// must remain with the tax owner. Only an unsubmitted local queue entry can be withdrawn.
export async function reverseReturnTax(tx: Tx, doc: ReturnDocument, voucherId: string, context: FinanceContext) {
  const locked = () => new StoneReturnAllocationError(409,
    'سند مالیاتی در صف قابل لغو نیست. وضعیت ارسال، دوره و تطبیق ارزش افزوده را بررسی کنید.');
  if (!doc.taxInvoiceId || !doc.invoiceId) throw locked();
  const tax = await tx.accountingTaxInvoice.findUnique({ where: { id: doc.taxInvoiceId },
    include: { outboxMessages: { include: { attempts: true } } } });
  const credit = await tx.accountingCommercialCustomerInvoice.findUnique({ where: { id: doc.invoiceId } });
  const voucher = await tx.accountingLedgerVoucher.findUnique({ where: { id: doc.voucherId } });
  if (!tax || !credit || !voucher || voucher.periodId !== context.periodId || voucher.bookId !== context.bookId ||
      tax.commercialInvoiceId !== credit.id || credit.taxInvoiceId !== tax.id || credit.status !== 'CREDIT_NOTE' ||
      tax.ledgerVoucherId !== doc.voucherId || credit.ledgerVoucherId !== doc.voucherId ||
      tax.documentKind !== 'RETURN' || !tax.referenceTaxInvoiceId || tax.status !== 'QUEUED' || tax.externalUniqueTaxId ||
      tax.outboxMessages.length !== 1 || await tx.accountingVatReconciliation.findFirst({
        where: { periodId: context.periodId, legalEntityId: context.rule.legalEntityId },
      })) throw locked();
  const [message] = tax.outboxMessages;
  if (message.attempts.length || message.claimedAt || !['PENDING', 'NEEDS_CHANNEL'].includes(message.status)) throw locked();
  const updated = await tx.accountingTaxOutboxMessage.updateMany({ where: {
    id: message.id, status: message.status, claimedAt: null, attempts: { none: {} },
  }, data: { status: 'CANCELLED' } });
  if (updated.count !== 1) throw locked();
  const invoice = await tx.accountingTaxInvoice.updateMany({ where: {
    id: tax.id, status: 'QUEUED', externalUniqueTaxId: null,
  }, data: { status: 'CANCELLED' } });
  if (invoice.count !== 1) throw locked();
  await tx.projectReturnCreditReversal.create({ data: { creditInvoiceId: credit.id, voucherId } });
  return tax.id;
}
