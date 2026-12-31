import { redeliveryHistory } from './projectReturnRedelivery';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, ProjectReturnPosting } from '@prisma/client';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { requireCustomerReversalManager, type CustomerTreasuryActor } from './accountingCustomerTreasury';
import { lockInventoryIdentities } from './inventoryIdentityLock';
import { readProjectReturnAllocationReview, type ProjectReturnReview } from './projectReturnAllocations';
import { lockProjectReturnCase, withProjectReturnCaseTransaction } from './projectReturnDraftState';
import { dependencies } from './projectReturnOperations';
import { postingOptions } from './stoneReturnFinalization';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';
import { type ReturnGroup, applyProjectReturnWithin, planProjectReturnWithin, reverseProjectReturnWithin, returnAdvancesClear } from './projectReturnSettlement';
import { postReturnGroup, reverseReturnDocument, type ReturnDocument } from './accountingProjectReturnFinance';
import { reverseLegacyDeliveryWithin } from './projectReturnDelivery';
import { readCurrentProjectReturnLegacyBase } from './projectReturnLegacyBase';

type Tx = Prisma.TransactionClient;
const conflict = (message = 'وضعیت پرونده تغییر کرده است. آن را دوباره باز کنید.'): never => {
  throw new StoneReturnAllocationError(409, message);
};

async function financialBlock(tx: Tx, review: ProjectReturnReview, previous?: ProjectReturnPosting) {
  if (previous?.kind === 'CANCEL') return null;
  if (review.receipt.visit) {
    const state = await dependencies(tx, review.receipt);
    if (state.stockBlock || state.reservations.length) return state.stockBlock || 'موجودی مرجوعی رزرو فعال دارد.';
  }
  if (!previous) return review.correctionBlocks.find(row => row.code !== 'CORRECTION_WITH_LOGISTICS')?.message ?? null;
  for (const effect of previous.effects as unknown as Awaited<ReturnType<typeof applyProjectReturnWithin>>) {
    if (!effect.creditItemId || !effect.command) continue;
    const credit = await tx.accountingCustomerOpenItem.findUnique({ where: { id: effect.creditItemId },
      include: { sourceSettlements: { where: { reversesId: null, reversedById: null } },
        allocationLines: true, advanceMovements: true } });
    if (!credit || credit.allocationLines.length || credit.sourceSettlements.length !== effect.command.allocationIds.length ||
        !returnAdvancesClear(credit.advanceMovements,effect.command) ||
        credit.sourceSettlements.some(row => row.reversedById || !effect.command!.allocationIds.includes(row.id))) {
      return 'ابتدا تسویه یا مصرف بستانکاری مرجوعی قبلی را تعیین تکلیف کنید.';
    }
  }
  return null;
}

export async function projectReturnPostingDetails(tx: Tx, review: ProjectReturnReview) {
  const history = await tx.projectReturnPosting.findMany({ where: { caseId: review.receipt.id }, orderBy: { number: 'desc' } });
  const books = await tx.accountingBook.findMany({ where: { isPrimary: true, baseCurrency: 'IRR' } });
  const options = await Promise.all(books.map(book => postingOptions(tx, book.id, new Date())));
  const postings = await Promise.all(history.map(async entry => ({
    id: entry.id, kind: entry.kind, versionId: entry.versionId, draftId: entry.draftId, previousId: entry.previousId,
    discountRials: String((entry.plan as unknown as ReturnGroup[]).reduce((sum, group) =>
      sum + BigInt(group.returnDiscount?.shareRials ?? '0'), 0n)),
    reason: entry.reason, actorId: entry.actorId, createdAt: entry.createdAt, amountRials: entry.amountRials.toFixed(),
    redeliveries: entry.draftId ? await redeliveryHistory(tx, entry.draftId) : [],
    documents: await Promise.all((entry.documents as unknown as ReturnDocument[]).map(async document => {
      const voucher = await tx.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: document.voucherId } });
      const tax = document.taxInvoiceId ? await tx.accountingTaxInvoice.findUniqueOrThrow({ where: { id: document.taxInvoiceId } }) : null;
      return { ...document, status: voucher.status, number: voucher.statutoryNumber, referenceNumber: voucher.referenceNumber,
        tax: tax && { serial: tax.internalSerial, externalId: tax.externalUniqueTaxId, reference: tax.referenceTaxInvoiceId, status: tax.status } };
    })),
  })));
  const latest = postings[0];
  let block = await financialBlock(tx, review, history[0]);
  if (!block && latest?.redeliveries.some(row => !row.released)) {
    block = 'ابتدا بارگیری وابسته به ارسال مجدد را تعیین تکلیف کنید.';
  }
  if (!block && latest?.kind !== 'CANCEL' && latest?.documents.some(doc =>
    !doc.reversesVoucherId && doc.tax && (doc.tax.status !== 'QUEUED' || doc.tax.externalId))) {
    block = 'سند مالیاتی مرجوعی قبلی در صف قابل لغو نیست. وضعیت ارسال را بررسی کنید.';
  }
  return { postings, options, financialBlock: block };
}

export async function finalizeProjectReturn(db: PrismaClient, caseId: string, actor: CustomerTreasuryActor, input: unknown) {
  const body = (input ?? {}) as Record<string, unknown>;
  const { requestId, expectedVersionId, expectedDraftId, previousId, periodId, postingRuleId, confirmed } = body;
  const cancel = body.cancel === true;
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (confirmed !== true || typeof requestId !== 'string' ||
      [requestId, expectedVersionId, periodId, postingRuleId, ...(cancel ? [] : [expectedDraftId])].some(id =>
        typeof id !== 'string' || !id.trim() || id.length > 200) || reason.length > 2000 ||
      (previousId !== null && typeof previousId !== 'string') || (cancel && !previousId)) {
    throw new StoneReturnAllocationError(400, 'نسخه، دوره و تأیید ثبت را بررسی کنید.');
  }
  if (previousId) {
    requireCustomerReversalManager(actor);
    if (reason.length < 8) throw new StoneReturnAllocationError(400, 'دلیل اصلاح یا لغو را با حداقل هشت نویسه ثبت کنید.');
  }
  const commandHash = hashAccountingEvidence({ caseId, actorId: actor.id, body });
  const result = await withProjectReturnCaseTransaction(db, async tx => {
    await lockProjectReturnCase(tx, caseId);
    const replay = await tx.projectReturnPosting.findUnique({ where: { requestId } });
    if (replay) {
      if (replay.commandHash !== commandHash) return conflict('این شناسه برای فرمان دیگری مصرف شده است.');
      return { id: replay.id, replayed: true };
    }
    const previous = await tx.projectReturnPosting.findFirst({ where: { caseId }, orderBy: { number: 'desc' } });
    const review = await readProjectReturnAllocationReview(tx, caseId);
    const { receipt, draft } = review;
    if (receipt.version.id !== expectedVersionId || previous?.kind === 'CANCEL' ||
        previousId !== (previous?.id ?? receipt.legacyFinalizationId) || receipt.operationStatus !== 'ACTIVE' ||
        (!cancel && (!draft || draft.id !== expectedDraftId || previous?.draftId === draft.id))) return conflict();
    if (!cancel && review.postingBlock) return conflict(review.postingBlock.message);
    const period = await tx.accountingPostingPeriod.findUnique({ where: { id: String(periodId) }, include: { fiscalYear: true } });
    const rule = await tx.accountingCustomerPostingRule.findUnique({ where: { id: String(postingRuleId) } });
    if (!period || !rule) return conflict('دوره یا قاعدهٔ ثبت موجود نیست.');
    const bookId = period.fiscalYear.bookId;
    const documentDate = new Date();
    const options = await postingOptions(tx, bookId, documentDate);
    if (!options.periods.some(p => p.id === period.id) || !options.rules.some(r => r.id === rule.id)) {
      return conflict('دوره باید باز و قاعدهٔ ثبت در همین دفتر معتبر باشد.');
    }
    const id = randomUUID();
    const context = { id, actor, bookId, documentDate, reason, periodId: period.id, fiscalYearId: period.fiscalYearId,
      rule, receivableLedgerId: rule.receivableAccountId, customerAdvanceLedgerId: rule.customerAdvanceAccountId };
    const documents: ReturnDocument[] = [];
    if (receipt.visit) {
      await lockInventoryIdentities(tx, receipt.version.items.flatMap(row => row.inventoryIdentityId ? [row.inventoryIdentityId] : []));
      const state = await dependencies(tx, receipt);
      if (state.stockBlock || state.reservations.length) return conflict(state.stockBlock || 'موجودی مرجوعی رزرو فعال دارد.');
    }
    if (previous) {
      await reverseProjectReturnWithin(tx, previous.effects as unknown as Awaited<ReturnType<typeof applyProjectReturnWithin>>, context, reason);
      for (const doc of previous.documents as unknown as ReturnDocument[]) {
        if (!doc.reversesVoucherId) documents.push(await reverseReturnDocument(tx, doc, context));
      }
    } else if (receipt.legacyFinalizationId) {
      const base = await readCurrentProjectReturnLegacyBase(tx, receipt.legacyFinalizationId, true);
      const blocks = review.correctionBlocks.filter(block => !cancel || block.code !== 'CORRECTION_WITH_LOGISTICS');
      if (base.sourceChanged || blocks.length) return conflict(blocks[0]?.message);
      await lockInventoryIdentities(tx, [base.inventoryIdentityId]);
      await reverseLegacyDeliveryWithin(tx, base, id, actor.id);
      for (const credit of base.credits) {
        documents.push(await reverseReturnDocument(tx, { voucherId: credit.voucherId, creditItemId: credit.openItemId,
          taxInvoiceId: credit.taxDocument.id, invoiceId: credit.creditInvoiceId }, context));
      }
    }
    const plan = cancel ? [] : await planProjectReturnWithin(tx, review);
    const discount = plan.reduce((sum, group) => sum + BigInt(group.returnDiscount?.shareRials ?? '0'), 0n);
    if (!cancel && (body.expectedDiscountRials ?? '0') !== String(discount)) {
      return conflict('سهم تخفیف تسویه تغییر کرده است. پیش‌نمایش را دوباره بررسی کنید.');
    }
    const credits: Awaited<ReturnType<typeof postReturnGroup>>[] = [];
    for (const group of plan) {
      const doc = await postReturnGroup(tx, group, context);
      documents.push(doc);
      credits.push(doc);
    }
    const effects = cancel ? [] : await applyProjectReturnWithin(tx, plan, credits, context);
    const amount = plan.reduce((sum, group) => sum + BigInt(group.amountRials), 0n).toString();
    if (!cancel && [review.issuedTotalRials, review.referencedTotalRials].some(value => value !== null && value !== String(BigInt(amount) + discount))) {
      return conflict('مبلغ سند چاپی یا ارجاع سپیدار با مبلغ جاری مغایرت دارد.');
    }
    await tx.projectReturnPosting.create({ data: {
      id, caseId, versionId: receipt.version.id, draftId: cancel ? null : draft!.id, number: (previous?.number ?? 0) + 1,
      kind: cancel ? 'CANCEL' : previousId ? 'CORRECT' : 'POST', previousId, requestId, commandHash, actorId: actor.id,
      amountRials: amount, reason, plan: JSON.parse(JSON.stringify(plan)), effects, documents,
    } });
    return { id, replayed: false };
  });
  return result ?? conflict();
}
