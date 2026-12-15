import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { CustomerAccountOperation, customerAccountOperationEvidence } from './accountingCustomerWorkspace';
import { requireAllocationReservationWithin } from './accountingCustomerAllocationFence';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';
import { requireNoConfirmedBankMatch, lockCustomerReceiptWithin, requireCustomerConsumptionDate } from './accountingCustomerTreasuryPrisma';
import { createAccountingLedgerApplication, IRR_ROUNDING_RULE_V1 } from './accountingLedgerFoundation';
import { createAccountingLedgerPrismaRepository } from './accountingLedgerPrismaRepository';

export async function reverseCustomerRefund(tx: Prisma.TransactionClient, input: CustomerAccountOperation, context: {
  profileId: string; partyId: string; bookId: string; fiscalYearId: string; refundId: string;
  payload: ReturnType<typeof customerAccountOperationEvidence>; hash: string;
}) {
  await requireAllocationReservationWithin(tx, context.profileId);
  await lockCustomerReceiptWithin(tx, context.refundId);
  await requireNoConfirmedBankMatch(tx, context.refundId);
  const refund = await tx.accountingTreasuryTransaction.findUniqueOrThrow({ where: { id: context.refundId },
    include: { allocations: { include: { lines: true } } } });
  const original = refund.postedVoucherId && await tx.accountingLedgerVoucher.findUnique({ where: { id: refund.postedVoucherId }, include: { lines: true } });
  const amount = input.amountRials;
  const allocation = refund.allocations[0];
  if (!original || refund.kind !== 'CUSTOMER_REFUND' || refund.direction !== 'OUTBOUND' || refund.profileId !== context.profileId
    || refund.legacyRefundId || original.status !== 'POSTED' || original.bookId !== context.bookId
    || original.sourceType !== 'CUSTOMER_ACCOUNT_OPERATION' || original.sourceHash !== refund.sourceHash
    || original.documentDate > input.occurredAt || original.lines.length !== 2 || amount <= 0n
    || !original.lines.some(line => line.partyId === context.partyId && BigInt(line.debitRials.toString()) === amount)
    || !original.lines.some(line => line.financialAccountId === refund.financialAccountId && BigInt(line.creditRials.toString()) === amount)
    || (refund.refundOfId ? refund.allocations.length !== 0 : refund.allocations.length !== 1 || allocation.reversedById || allocation.reversesId
      || allocation.lines.length !== 1 || BigInt(allocation.lines[0].amountRials.toString()) !== amount))
    throw new AccountingCustomerTreasuryError('REFUND_REVERSAL_INVALID', 'استرداد، تطبیق بانکی و سند اصلی را بررسی کنید.', 409);
  await requireCustomerConsumptionDate(tx, { receiptId: refund.refundOfId ?? undefined, creditItemId: allocation?.lines[0].openItemId }, input.occurredAt);
  const source = { type: 'CUSTOMER_ACCOUNT_OPERATION', id: input.idempotencyKey, version: 1, payload: context.payload, hash: context.hash };
  const app = createAccountingLedgerApplication(createAccountingLedgerPrismaRepository(tx, true), { now: () => new Date(), nextReference: () => `ACC-${randomUUID()}` });
  const draft = await app.createManualDraft({ bookId: context.bookId, fiscalYearId: context.fiscalYearId, periodId: input.periodId,
    idempotencyKey: input.idempotencyKey, correlationId: input.idempotencyKey, description: input.reason,
    documentDate: input.occurredAt, occurredAt: input.occurredAt, source, actor: input.actor,
    lines: original.lines.map(line => ({ accountId: line.accountId, partyId: line.partyId ?? undefined,
      financialAccountId: line.financialAccountId ?? undefined, dimensions: [], description: input.reason,
      debitRials: BigInt(line.creditRials.toString()), creditRials: BigInt(line.debitRials.toString()),
      originalAmount: amount.toString(), originalCurrency: 'IRR', rawAmountBeforeRounding: amount.toString(),
      roundingRuleVersion: IRR_ROUNDING_RULE_V1, evidence: source })) });
  const posted = await app.postVoucher({ voucherId: draft.id, actor: input.actor, reason: input.reason });
  await tx.accountingTreasuryTransaction.create({ data: { profileId: context.profileId, financialAccountId: refund.financialAccountId,
    kind: 'CUSTOMER_REFUND_REVERSAL', direction: 'INBOUND', amountRials: amount.toString(), refundOfId: refund.refundOfId,
    idempotencyKey: input.idempotencyKey, sourceType: 'CUSTOMER_REFUND_REVERSAL', sourceId: refund.id, sourceVersion: 1,
    sourceHash: context.hash, occurredAt: input.occurredAt, postedVoucherId: posted.id, createdBy: input.actor.id } });
  if (allocation) {
    const reversal = await tx.accountingSettlementAllocation.create({ data: { treasuryTransactionId: refund.id,
      reversesId: allocation.id, idempotencyKey: input.idempotencyKey, ledgerVoucherId: posted.id,
      createdBy: input.actor.id, reason: input.reason, lines: { create: { openItemId: allocation.lines[0].openItemId, amountRials: amount.toString() } } } });
    await tx.accountingSettlementAllocation.update({ where: { id: allocation.id }, data: { reversedById: reversal.id } });
  }
  return { profileId: context.profileId, voucherId: posted.id };
}
