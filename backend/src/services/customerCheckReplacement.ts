import { requireVerifiedOpeningSource } from './customerOpeningUsage';
import { assertCustomerFinanceTransaction } from './customerFinanceTransaction';
import { findPostingAccount } from './accountingSupplyChainPosting';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from './accountingCustomerTreasury';
import { createAccountingLedgerApplication, hashAccountingEvidence, IRR_ROUNDING_RULE_V1 } from './accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from './accountingLedgerPrismaRepository';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';
import { replacedCustomerCheckRials } from './accountingCustomerReceiptBalance';
import { requireCustomerReceiptSourceDate } from './accountingCustomerReceiptSource';
import { allocateCustomerReceiptPrisma, projectCustomerAccountPrisma, requireCustomerConsumptionDate, requireSettlementSource } from './accountingCustomerTreasuryPrisma';

type Context = {
  bookId: string; fiscalYearId: string; periodId: string; occurredAt: Date; reason: string; reference: string;
  actor: CustomerTreasuryActor; idempotencyKey: string; profileId: string; receiptId: string; expectedSequence: number;
};
export type Replacement = { receiptId: string; amountRials: bigint };
type Command = Context & {
  kind: 'CHECK_REPLACE'; amountRials: bigint; disposition: string; replacements: Replacement[];
  customerAdvanceLedgerId: string; receivableLedgerId: string;
};
const invalid = (message: string): never => { throw new AccountingCustomerTreasuryError('INVALID_CHECK_REPLACEMENT', message, 409); };

async function post(tx: Prisma.TransactionClient, input: Context, checkId: string, partyId: string, payload: object,
  debits: Array<[string, bigint]>, credit: string, key: string, creditPartyId = partyId) {
  const evidence = { type: 'CHECK_INSTRUMENT', id: checkId, version: input.expectedSequence + 1,
    payload, hash: hashAccountingEvidence(payload) };
  const line = (accountId: string, amount: bigint, debit: boolean) => ({ accountId, partyId: debit ? partyId : creditPartyId,
    debitRials: debit ? amount : 0n, creditRials: debit ? 0n : amount, description: input.reason,
    dimensions: [], originalAmount: amount.toString(), originalCurrency: 'IRR', rawAmountBeforeRounding: amount.toString(),
    roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence });
  const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true),
    { now: () => new Date(), nextReference: () => `ACC-${randomUUID()}` });
  const draft = await app.createManualDraft({ bookId: input.bookId, fiscalYearId: input.fiscalYearId, periodId: input.periodId,
    idempotencyKey: key, correlationId: input.idempotencyKey, documentDate: input.occurredAt, occurredAt: input.occurredAt,
    description: input.reason, source: evidence, actor: input.actor, lines: [
      ...debits.filter(([, value]) => value > 0n).map(([id, value]) => line(id, value, true)),
      line(credit, debits.reduce((sum, [, value]) => sum + value, 0n), false),
    ] });
  return app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason });
}

export async function replaceCheckWithin(tx: Prisma.TransactionClient, input: Command) {
  assertCustomerFinanceTransaction(tx);
  const payload = { ...input, actor: undefined };
  const hash = hashAccountingEvidence(payload);
  const prior = await tx.accountingCheckInstrumentEvent.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (prior) {
    if (prior.actorId !== input.actor.id || prior.evidenceHash !== hash) return invalid('کلید ثبت برای فرمان دیگری استفاده شده است.');
    return prior;
  }
  await requireAllocationReservationWithin(tx, input.profileId);
  const original = await tx.accountingTreasuryTransaction.findUnique({ where: { id: input.receiptId },
    include: { profile: true, checkInstrument: { include: { events: { orderBy: { sequence: 'desc' } } } } } });
  const check = original?.checkInstrument;
  if (!check || !original?.profile || original.profileId !== input.profileId || original.componentKind !== 'CHECK'
    || original.kind !== 'CUSTOMER_RECEIPT' || !['RECEIVED','ENDORSED'].includes(check.status))
    return invalid('اصل چک نزد صندوق یا تأمین‌کننده را انتخاب کنید.');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${check.id}))`;
  await requireVerifiedOpeningSource(tx, input.profileId, 'receipt:' + original.id);
  await requireCustomerConsumptionDate(tx, { receiptId: original.id }, input.occurredAt);
  await requireCustomerReceiptSourceDate(tx, original, input.occurredAt);
  await requireSettlementSource(tx, original.postedVoucherId, input.bookId, input.occurredAt);
  const received = await tx.accountingLedgerVoucher.findUniqueOrThrow({ where: { id: original.postedVoucherId! },
    include: { lines: { include: { account: true } } } });
  const assets = received.lines.filter(line => line.account.statementRole === 'ASSET'
    && line.account.partyRequirement === 'REQUIRED' && line.debitRials.isPositive() && !line.debitRials.isZero());
  const custody = original.sourceAssetLedgerId ?? (assets.length === 1 ? assets[0].accountId : null);
  if (!custody) return invalid('معین حضانت چک مشخص نیست.');
  const last = check.events[0];
  const pending = check.status === 'ENDORSED';
  const remaining = BigInt(check.amountRials.toFixed()) - replacedCustomerCheckRials(check.events)
    - BigInt(check.clearedRials.toFixed()) - BigInt(check.unpaidRials.toFixed()) - input.amountRials;
  if (!last || last.sequence !== input.expectedSequence || last.occurredAt > input.occurredAt || remaining < 0n ||
    input.disposition !== (pending ? 'SUPPLIER_PENDING' : remaining ? 'HELD' : 'RETURNED') ||
    input.amountRials <= 0n || input.replacements.reduce((sum, row) => sum + row.amountRials, 0n) !== input.amountRials ||
    new Set(input.replacements.map(row => row.receiptId)).size !== input.replacements.length)
    return invalid('مانده، تاریخ، سهم‌ها و وضعیت اصل چک را دوباره بررسی کنید.');
  const account = await projectCustomerAccountPrisma(tx, { profileId: input.profileId, asOf: new Date() });
  const receipt = account.receipts.find(row => row.id === input.receiptId);
  if (!receipt) return invalid('دریافت چک معتبر نیست.');
  // The portion already spent needs a linked settlement. Unused value moves to the new free sources.
  const unused = receipt.remainingRials > remaining ? receipt.remainingRials - remaining : 0n;
  if (unused > receipt.freeRials || unused > input.amountRials) return invalid('ابتدا تخصیص یا رزرو بخش مصرف‌نشده را آزاد کنید.');
  const consumed = input.amountRials - unused;
  const obligationId = consumed ? randomUUID() : null;
  let left = consumed;
  // Follow the chain towards earlier instruments. A cheque may replace a replacement,
  // but no earlier instrument in its chain can be its own funding source.
  const ancestors = new Set([original.id]);
  const checkReceipts = new Map(account.receipts.filter(row => row.checkInstrumentId).map(row => [row.checkInstrumentId!, row.id]));
  const parents = new Map<string, Set<string>>();
  const link = (sourceId: string, parentId: string) => {
    const ids = parents.get(sourceId) ?? new Set<string>();
    ids.add(parentId);
    parents.set(sourceId, ids);
  };
  for (const event of account.replacementHistory) for (const share of event.shares) link(share.receiptId, event.receiptId);
  const obligations = new Map(account.activityItems.filter(row => row.checkInstrumentId).map(row => [row.id, row.checkInstrumentId!]));
  for (const row of account.receipts) for (const allocation of row.allocations) if (!allocation.reversedAt)
    for (const line of allocation.lines) {
      const priorId = checkReceipts.get(obligations.get(line.openItemId) ?? '');
      if (priorId) link(row.id, priorId);
    }
  for (const id of ancestors) for (const priorId of parents.get(id) ?? []) ancestors.add(priorId);
  const sources = await tx.accountingTreasuryTransaction.findMany({ where: {
    id: { in: input.replacements.map(row => row.receiptId) }, profileId: input.profileId, kind: 'CUSTOMER_RECEIPT',
  }, include: { checkInstrument: true, adjustments: true } });
  for (const source of sources) {
    await requireVerifiedOpeningSource(tx, input.profileId, 'receipt:' + source.id);
    await requireCustomerReceiptSourceDate(tx, source, input.occurredAt);
    await requireSettlementSource(tx, source.postedVoucherId, input.bookId, input.occurredAt);
    await requireCustomerConsumptionDate(tx, { receiptId: source.id }, input.occurredAt);
    if (source.adjustments.some(row => row.occurredAt > input.occurredAt)
      || ((source.componentKind === 'CHECK' || source.sourceType === 'CHECK_INSTRUMENT')
        && (!source.checkInstrument || !['RECEIVED', 'DEPOSITED', 'CLEARED', 'PARTIAL_SETTLED'].includes(source.checkInstrument.status))))
      return invalid('وضعیت یا تاریخ منبع جایگزین معتبر نیست.');
  }
  const shares = input.replacements.map(row => {
    const source = account.receipts.find(item => item.id === row.receiptId);
    if (!source || ancestors.has(row.receiptId) || source.pledgedRials + row.amountRials > source.effectiveAmountRials || row.amountRials <= 0n || source.freeRials < row.amountRials ||
      source.occurredAt > input.occurredAt || !source.postedVoucherId) return invalid('دریافت جایگزین آزاد و متعلق به همین مشتری باشد.');
    const applied = left < row.amountRials ? left : row.amountRials;
    left -= applied;
    return { ...row, applied };
  });
  // Custody has already been credited at endorsement. Until the recipient returns the
  // instrument the replacement is a liability to that recipient, not a second customer credit.
  const supplier = pending && check.custodianId
    ? await tx.accountingPayableCheck.findUnique({ where: { id: check.custodianId } }) : null;
  if (pending && (!supplier || supplier.sourceCustomerPaymentId !== original.id || supplier.kind !== 'ASSIGNED_CUSTOMER'
    || !['ENDORSED', 'DELIVERED', 'DEPOSITED'].includes(supplier.status))) return invalid('گردش چک نزد تأمین‌کننده منطبق نیست.');
  const supplierLedgerId = supplier ? await findPostingAccount(tx,
    { bookId: input.bookId, documentDate: input.occurredAt }, 'SUPPLIER_PAYABLE') : undefined;
  const evidence = { ...payload, obligationId, unusedRials: unused, shares, supplierCheckId: check.custodianId,
    supplierPartyId: supplier?.supplierPartyId, supplierLedgerId };
  const voucher = await post(tx, input, check.id, original.profile.accountingPartyId, evidence,
    [[input.receivableLedgerId, consumed], [input.customerAdvanceLedgerId, unused]],
    supplierLedgerId ?? custody, input.idempotencyKey, supplier?.supplierPartyId);
  if (unused) await tx.accountingCustomerReceiptAdjustment.create({ data: {
    receiptId: original.id, kind: 'CHECK_REPLACE', deltaRials: (-unused).toString(), occurredAt: input.occurredAt,
    ledgerVoucherId: voucher.id, idempotencyKey: input.idempotencyKey, commandHash: hash,
    reason: input.reason, reference: input.reference, createdBy: input.actor.id,
  } });
  if (obligationId) {
    await tx.accountingCustomerOpenItem.create({ data: {
      id: obligationId, profileId: input.profileId, kind: 'RECEIVABLE', sourceKind: 'CHECK_OBLIGATION',
      description: `جایگزینی چک ${check.serialNumber} · ${input.reference}`,
      originalRials: consumed.toString(), dueAt: input.occurredAt, postedAt: new Date(), ledgerVoucherId: voucher.id,
    } });
    for (const share of shares) if (share.applied) await allocateCustomerReceiptPrisma(tx, {
      ...input, treasuryTransactionId: share.receiptId, documentDate: input.occurredAt,
      idempotencyKey: input.idempotencyKey + ':' + share.receiptId, correlationId: input.idempotencyKey,
      allocations: [{ openItemId: obligationId, amountRials: share.applied }],
    });
  }
  const done = !pending && !remaining;
  const event = await tx.accountingCheckInstrumentEvent.create({ data: {
    checkInstrumentId: check.id, sequence: last.sequence + 1, idempotencyKey: input.idempotencyKey,
    eventType: done ? 'REPLACED' : 'PARTIAL_REPLACEMENT', occurredAt: input.occurredAt, actorId: input.actor.id,
    ledgerVoucherId: voucher.id, evidenceHash: hash,
    evidence: JSON.parse(JSON.stringify(evidence, (_, value) => typeof value === 'bigint' ? value.toString() : value)),
  } });
  if (done) await tx.accountingCheckInstrument.update({ where: { id: check.id }, data: { status: 'REPLACED' } });
  return event;
}

/** Clear each temporary supplier liability using the original account, even after a rule change. */
export async function resolveSupplierReplacement(tx: Prisma.TransactionClient, input: Context, check: {
  id: string; events: Array<{ evidence: unknown; id: string }>;
}, supplierCheckId: string, supplierPartyId: string, custody: string, customerPartyId: string) {
  const cleared: Array<{ replacementEventId: string; ledgerVoucherId: string }> = [];
  for (const event of check.events) {
    const row = event.evidence as { kind?: string; supplierCheckId?: string; supplierPartyId?: string;
      supplierLedgerId?: string; amountRials?: string; disposition?: string };
    if (row?.kind !== 'CHECK_REPLACE' || row.disposition !== 'SUPPLIER_PENDING') continue;
    if (row.supplierCheckId !== supplierCheckId || row.supplierPartyId !== supplierPartyId || !row.supplierLedgerId)
      return invalid('طرف حساب جایگزینی با تحویل‌دهنده چک منطبق نیست.');
    const voucher = await post(tx, input, check.id, supplierPartyId,
      { kind: 'CLEAR_REPLACEMENT', supplierCheckId, replacementEventId: event.id, receiptId: input.receiptId },
      [[row.supplierLedgerId, BigInt(row.amountRials!)]], custody, input.idempotencyKey + ':' + event.id, customerPartyId);
    cleared.push({ replacementEventId: event.id, ledgerVoucherId: voucher.id });
  }
  return cleared;
}
