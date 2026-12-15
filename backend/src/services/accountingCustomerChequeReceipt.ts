import { Prisma } from '@prisma/client';
import { AccountingCustomerTreasuryError, type CustomerTreasuryActor } from './accountingCustomerTreasury';
import { createReceivableCheckPrisma, normalizeSayadId, recordSingleCustomerChequeReceiptPrisma } from './accountingCustomerTreasuryPrisma';
import { requireCustomerSourceSharesWithin } from './customerSemanticCompatibility';
import { tehranCivilDateKey } from './tehranBusinessCalendar';

export type CustomerChequeReceipt = { assetLedgerId: string } & (
  { existingCheckId: string; serialNumber?: never; bankName?: never; sayadId?: never; dueAt?: never } |
  { existingCheckId?: never; serialNumber: string; bankName: string; sayadId?: string; dueAt: Date }
);

const invalid = (code: string, message: string, status = 409): never => {
  throw new AccountingCustomerTreasuryError(code, message, status);
};

const receiptCandidate = {
  status: 'RECEIVED', direction: 'RECEIVABLE', receipt: null, sepidarOpening: null,
  clearedRials: 0, unpaidRials: 0,
  events: { some: { sequence: 1, eventType: 'RECEIVED', ledgerVoucherId: null },
    every: { sequence: 1, eventType: 'RECEIVED', ledgerVoucherId: null } },
} satisfies Prisma.AccountingCheckInstrumentWhereInput;

type ChequeReceiptIdentity = {
  kind: string; componentKind: string; sourceType: string; sourceId: string; checkInstrumentId: string | null;
  receiptGroupId: string | null; sourceParentId: string | null; sourceAssetLedgerId: string | null;
};

function isSingleChequeReceipt(receipt: ChequeReceiptIdentity | null): boolean {
  return receipt?.kind === 'CUSTOMER_RECEIPT' && receipt.componentKind === 'CHECK'
    && receipt.sourceType === 'CHECK_INSTRUMENT' && receipt.sourceId === receipt.checkInstrumentId
    && Boolean(receipt.sourceAssetLedgerId) && !receipt.receiptGroupId && !receipt.sourceParentId;
}

export async function requireCustomerChequeLifecycleWithin(tx: Prisma.TransactionClient, receipt: ChequeReceiptIdentity | null) {
  if (!isSingleChequeReceipt(receipt)) await requireCustomerSourceSharesWithin(tx);
}

export async function resolveCustomerChequeWorkspaceDateWithin(tx: Prisma.TransactionClient, input: {
  profileId: string; receiptId: string; occurredAt: Date; expectedSequence?: number;
}) {
  // The workspace sends calendar dates as UTC midnight. Keep explicit instants exact.
  if (input.occurredAt.getTime() % 86_400_000 !== 0) return input.occurredAt;
  const receipt = await tx.accountingTreasuryTransaction.findFirst({
    where: { id: input.receiptId, profileId: input.profileId, componentKind: 'CHECK' },
  });
  if (!receipt || !isSingleChequeReceipt(receipt)) return input.occurredAt;
  const sequence = input.expectedSequence ?? 0;
  const previous = !Number.isInteger(sequence) || sequence < 1 || sequence > 2_147_483_647 || !receipt.checkInstrumentId ? null
    : await tx.accountingCheckInstrumentEvent.findUnique({
      where: { checkInstrumentId_sequence: { checkInstrumentId: receipt.checkInstrumentId, sequence } },
      select: { occurredAt: true },
    });
  // The expected predecessor is stable on replay, after the new event has been written.
  const earliest = previous && previous.occurredAt > receipt.occurredAt ? previous.occurredAt : receipt.occurredAt;
  return earliest > input.occurredAt && tehranCivilDateKey(earliest) === tehranCivilDateKey(input.occurredAt)
    ? earliest : input.occurredAt;
}

export async function listCustomerChequeReceiptCandidates(tx: Prisma.TransactionClient, profileId: string, legalEntityId: string, asOf: Date) {
  const checks = await tx.accountingCheckInstrument.findMany({
    where: { ...receiptCandidate, profileId, legalEntityId },
    select: { id: true, serialNumber: true, bankName: true, amountRials: true, dueAt: true, events: { select: { occurredAt: true } } },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
  });
  const heldIds = checks.map(row => row.id);
  if (!heldIds.length) return [];
  const [vouchers, legacyReceipts] = await Promise.all([
    tx.accountingLedgerVoucher.findMany({
      where: { sourceType: 'CHECK_INSTRUMENT', sourceId: { in: heldIds }, status: 'POSTED' },
      select: { sourceId: true },
    }),
    tx.accountingTreasuryTransaction.findMany({
      where: { sourceType: 'CHECK_INSTRUMENT', sourceId: { in: heldIds } },
      select: { sourceId: true },
    }),
  ]);
  const used = new Set([...vouchers, ...legacyReceipts].map(row => row.sourceId));
  return checks.flatMap(({ events, ...check }) =>
    !used.has(check.id) && events[0].occurredAt <= asOf ? [{ ...check, receivedAt: events[0].occurredAt }] : []);
}

type CustomerChequeReceiptInput = {
  profileId: string; legalEntityId: string; bookId: string; fiscalYearId: string; periodId: string;
  amountRials: bigint; financialAccountId: string; customerAdvanceLedgerId: string;
  disallowedAssetLedgerIds: string[]; occurredAt: Date; reason: string; reference: string;
  idempotencyKey: string; correlationId: string; actor: CustomerTreasuryActor; cheque: CustomerChequeReceipt;
};

export function recordCustomerChequeReceiptWithin(tx: Prisma.TransactionClient, input: CustomerChequeReceiptInput) {
  return recordSingleCustomerChequeReceiptPrisma(tx, () => prepareCustomerChequeReceiptWithin(tx, input));
}

async function prepareCustomerChequeReceiptWithin(tx: Prisma.TransactionClient, input: CustomerChequeReceiptInput) {
  const { cheque, actor } = input;
  const sourcePayload = { ...input, actor: actor.id };
  const prior = await tx.accountingTreasuryTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  let checkId: string;

  if (prior) {
    if (!prior.checkInstrumentId || (cheque.existingCheckId && prior.checkInstrumentId !== cheque.existingCheckId)) {
      return invalid('IDEMPOTENCY_KEY_REUSED', 'کلید تکرار دریافت برای فرمان متفاوتی استفاده شده است.');
    }
    checkId = prior.checkInstrumentId;
  } else {
    const [financial, ledger] = await Promise.all([
      tx.accountingFinancialAccount.findUnique({ where: { id: input.financialAccountId } }),
      tx.accountingLedgerAccount.findUnique({ where: { id: cheque.assetLedgerId }, include: { dimensionRules: { where: { requirement: 'REQUIRED' } } } }),
    ]);
    if (!financial || financial.legalEntityId !== input.legalEntityId || financial.currency !== 'IRR'
      || financial.activeFrom > input.occurredAt || (financial.activeTo && financial.activeTo < input.occurredAt)) {
      return invalid('FINANCIAL_ACCOUNT_INVALID', 'حساب مالی نگهداری چک معتبر نیست.');
    }
    if (!ledger || ledger.bookId !== input.bookId || ledger.level !== 'MOIN' || ledger.retiredAt
      || ledger.effectiveFrom > input.occurredAt || (ledger.effectiveTo && ledger.effectiveTo < input.occurredAt)
      || ledger.statementRole !== 'ASSET' || ledger.normalSide !== 'DEBIT' || ledger.partyRequirement !== 'REQUIRED'
      || ledger.financialAccountRequirement !== 'FORBIDDEN' || ledger.dimensionRules.length
      || input.disallowedAssetLedgerIds.includes(ledger.id)) {
      return invalid('CHECK_POSTING_INVALID', 'معین اسناد دریافتنی نزد صندوق معتبر نیست.');
    }
    if (cheque.existingCheckId !== undefined) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cheque.existingCheckId}))`;
      const candidates = await listCustomerChequeReceiptCandidates(tx, input.profileId, input.legalEntityId, input.occurredAt);
      const selected = candidates.find(row => row.id === cheque.existingCheckId);
      if (!selected || input.amountRials !== 0n || selected.receivedAt.getTime() !== input.occurredAt.getTime()) {
        return invalid('RECEIPT_CHECK_INVALID', 'چک برای این دریافت یا تاریخ تحویل ثبت‌شده قابل انتخاب نیست.');
      }
      checkId = selected.id;
    } else {
      const sayadId = cheque.sayadId ? normalizeSayadId(cheque.sayadId) : undefined;
      if (!cheque.serialNumber.trim() || !cheque.bankName.trim() || (cheque.sayadId && !sayadId)
        || !Number.isFinite(cheque.dueAt.getTime()) || input.amountRials <= 0n) {
        return invalid('INVALID_CHECK_RECEIPT', 'شماره، بانک، مبلغ و سررسید چک را بررسی کنید. شناسه صیادی، در صورت درج، ۱۶ رقمی باشد.', 400);
      }
      checkId = (await createReceivableCheckPrisma(tx, { legalEntityId: input.legalEntityId, profileId: input.profileId,
        serialNumber: cheque.serialNumber, sayadId, bankName: cheque.bankName, dueAt: cheque.dueAt,
        amountRials: input.amountRials, occurredAt: input.occurredAt, evidence: sourcePayload, actor, rejectDuplicateCustodyIdentity: true })).id;
    }
  }

  const check = await tx.accountingCheckInstrument.findUniqueOrThrow({ where: { id: checkId } });
  return { ...input, bankAccountLedgerId: cheque.assetLedgerId,
    amountRials: BigInt(check.amountRials.toString()), checkInstrumentId: checkId,
    source: { type: 'CHECK_INSTRUMENT', id: checkId, version: 1, payload: sourcePayload } };
}
