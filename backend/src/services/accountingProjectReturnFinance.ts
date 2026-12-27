import type { AccountingCustomerPostingRule, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ledgerApp, ledgerLine, lineEvidence } from './accountingCustomerTreasuryPrisma';
import { hashAccountingEvidence } from './accountingLedgerFoundation';
import { partnerOwner } from './accountingPartnerWorkspace';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';
import { customerCompoundCommandWithin } from './accountingCustomerCommand';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';
import type { applyProjectReturnWithin, ReturnGroup } from './projectReturnSettlement';
import { deliverReturnWithin } from './projectReturnDelivery';
import { deriveReturnTax, issueReturnTax, reverseReturnTax } from './accountingProjectReturnTax';

type Tx = Prisma.TransactionClient;
export type FinanceContext = Parameters<typeof applyProjectReturnWithin>[3] & {
  id: string; rule: AccountingCustomerPostingRule; reason: string;
};
export type ReturnDocument = {
  voucherId: string; invoiceId: string | null; creditItemId: string | null; taxInvoiceId: string | null;
  reversesVoucherId?: string; pending?: boolean;
};

function conflict(): never {
  throw new StoneReturnAllocationError(409, 'حساب مشتری، اسناد قبلی یا ماندهٔ بستانکاری با ثبت مرجوعی سازگار نیست.');
}

async function requireParty(tx: Tx, profileId: string, context: FinanceContext) {
  const profile = await tx.accountingCustomerProfile.findUniqueOrThrow({ where: { id: profileId } });
  if (profile.legalEntityId !== context.rule.legalEntityId || profile.activeFrom > context.documentDate || profile.activeTo) return conflict();
  if (profile.partySourceKind === 'PARTNER') await partnerOwner(tx, profile.partySourceId, { actorId: context.actor.id, write: true });
  else if (profile.partySourceKind !== 'CUSTOMER') return conflict();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-account:' + profile.partySourceId}))`;
  await requireAllocationReservationWithin(tx, profile.id);
  return profile;
}

async function post(tx: Tx, context: FinanceContext, source: ReturnType<typeof lineEvidence>,
  lines: ReturnType<typeof ledgerLine>[], description: string) {
  const { bookId, fiscalYearId, periodId, documentDate, actor } = context;
  const app = ledgerApp(tx, documentDate);
  const draft = await app.createManualDraft({ bookId, fiscalYearId, periodId, documentDate, actor, source, lines,
    occurredAt: documentDate, description, idempotencyKey: source.id, correlationId: context.id });
  return app.postVoucher({ voucherId: draft.id, actor, reason: context.reason || description });
}

export async function postReturnGroup(tx: Tx, group: ReturnGroup, context: FinanceContext) {
  const { rule, documentDate } = context;
  const profile = await requireParty(tx, group.profileId, context);
  const value = BigInt(group.amountRials);
  const delivery = await deliverReturnWithin(tx, group, context.actor.id);
  const tax = await deriveReturnTax(tx, group, context, delivery);
  const sourceId = 'project-return:' + randomUUID();
  const evidence = lineEvidence('PROJECT_RETURN', sourceId, 1, {
    postingId: context.id, group, ruleId: rule.id, ruleVersion: rule.version, tax: tax?.lines ?? null,
    pending: !tax || tax.pending,
  });
  const vat = tax?.vat ?? 0n;
  const cost = tax?.cost ?? 0n;
  const revenue = value - vat;
  const voucher = await post(tx, context, evidence, [
    ...(revenue ? [ledgerLine({ accountId: rule.revenueAccountId, evidence, description: 'برگشت خالص فروش با تعدیل تجاری',
      ...(revenue > 0n ? { debitRials: revenue } : { creditRials: -revenue }) })] : []),
    ...(vat ? [ledgerLine({ accountId: rule.outputTaxAccountId, debitRials: vat, evidence, description: 'برگشت مالیات فروش' })] : []),
    ...(value ? [ledgerLine({ accountId: rule.receivableAccountId, creditRials: value, evidence, partyId: profile.accountingPartyId,
      description: 'بستانکاری مرجوعی پروژه' })] : []),
    ...(cost ? [ledgerLine({ accountId: rule.inventoryAccountId, debitRials: cost, evidence, description: 'بازگشت موجودی مستند' }),
      ledgerLine({ accountId: rule.costAccountId, creditRials: cost, evidence, description: 'برگشت بهای تمام‌شده' })] : []),
  ], 'ثبت قطعی مرجوعی پروژه');
  const links = tax ? await issueReturnTax(tx, tax, voucher.id, context, evidence.hash) : { invoiceId: null, taxInvoiceId: null };
  const credit = value ? await tx.accountingCustomerOpenItem.create({ data: {
    profileId: profile.id, contractId: group.contractId, invoiceId: links.invoiceId,
    ledgerVoucherId: links.invoiceId ? null : voucher.id, sourceKind: 'PROJECT_RETURN', kind: 'CREDIT',
    description: 'مرجوعی پروژه ' + group.caseId, originalRials: group.amountRials, dueAt: documentDate, postedAt: voucher.postedAt!,
  } }) : null;
  return { ...links, delivery, voucherId: voucher.id, creditItemId: credit?.id ?? null, pending: !tax || tax.pending };
}

export async function reverseReturnDocument(tx: Tx, doc: ReturnDocument, context: FinanceContext): Promise<ReturnDocument> {
  const original = await tx.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: doc.voucherId }, include: { lines: true } });
  if (original.status !== 'POSTED' || original.bookId !== context.bookId ||
      !['PROJECT_RETURN', 'EXCESS_RETURN_FINALIZED'].includes(original.sourceType) ||
      hashAccountingEvidence(original.sourcePayload) !== original.sourceHash) return conflict();
  if (!doc.creditItemId && original.sourceType === 'PROJECT_RETURN') {
    const group = (original.sourcePayload as unknown as { group: ReturnGroup }).group;
    if (!group.returnDiscount || group.amountRials !== '0' || !doc.invoiceId) return conflict();
    await requireParty(tx, group.profileId, context);
  }
  const key = 'project-return-reversal:' + original.id;
  const evidence = lineEvidence('PROJECT_RETURN_REVERSAL', key, 1, {
    postingId: context.id, reversesVoucherId: original.id, sourceHash: original.sourceHash, reason: context.reason,
  });
  const voucher = await post(tx, context, evidence, original.lines.map(line => ledgerLine({
    accountId: line.accountId, partyId: line.partyId ?? undefined, description: context.reason, evidence,
    ...(line.debitRials.gt(0) ? { creditRials: BigInt(line.debitRials.toFixed()) } : { debitRials: BigInt(line.creditRials.toFixed()) }),
  })), 'اصلاح مرجوعی پروژه');
  if (doc.creditItemId) {
    const item = await tx.accountingCustomerOpenItem.findUniqueOrThrow({ where: { id: doc.creditItemId },
      include: { invoice: true, sourceSettlements: true, advanceMovements: true, allocationLines: true } });
    const profile = await requireParty(tx, item.profileId, context);
    if (item.kind !== 'CREDIT' || (item.invoice?.ledgerVoucherId ?? item.ledgerVoucherId) !== original.id ||
        item.sourceSettlements.some(row => !row.reversedById && !row.reversesId) || item.allocationLines.length ||
        item.advanceMovements.reduce((sum, movement) => sum + BigInt(movement.deltaRials.toFixed()), 0n)) return conflict();
    const debit = await tx.accountingCustomerOpenItem.create({ data: {
      profileId: profile.id, contractId: item.contractId, ledgerVoucherId: voucher.id, kind: 'RECEIVABLE',
      sourceKind: 'PROJECT_RETURN_REVERSAL', description: context.reason, originalRials: item.originalRials,
      dueAt: context.documentDate, postedAt: voucher.postedAt!,
    } });
    const line = { openItemId: debit.id, amountRials: item.originalRials.toFixed() };
    const command = { kind: 'ALLOCATION', confirmed: true, reversesVoucherId: original.id,
      sourceAllocations: [{ creditItemId: item.id, allocations: [line] }] };
    const sourcePlanHash = hashAccountingEvidence(command);
    await tx.accountingCustomerAllocationIntent.create({ data: {
      profileId: profile.id, accountId: profile.id, ownerId: context.actor.id, idempotencyKey: key,
      commandHash: sourcePlanHash, command,
    } });
    await customerCompoundCommandWithin(tx, { idempotencyKey: key, actor: context.actor, profileId: profile.id,
      payload: command, kind: 'ALLOCATION' }, async () => {
      const match = await tx.accountingSettlementAllocation.create({ data: {
        creditItemId: item.id, parentCommandKey: key, sourcePlanHash, idempotencyKey: key + ':' + item.id,
        ledgerVoucherId: voucher.id, reason: context.reason, createdBy: context.actor.id, createdAt: voucher.postedAt!,
        lines: { create: { ...line, createdAt: voucher.postedAt! } },
      } });
      return { id: key, allocationIds: [match.id] };
    });
  }
  const taxInvoiceId = doc.invoiceId ? await reverseReturnTax(tx, doc, voucher.id, context) : null;
  return { voucherId: voucher.id, reversesVoucherId: original.id, invoiceId: null, creditItemId: null, taxInvoiceId };
}
