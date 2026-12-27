import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { hashCustomerTreasuryEvidence } from '../accountingCustomerTreasury';
import { recordCustomerReceiptPrisma } from '../accountingCustomerTreasuryPrisma';

test('new receipts reject cross-posting cash and bank funds, including a direct bank receipt', async () => {
  for (const [componentKind, kind, sourceType] of [
    [undefined, 'BANK', 'CASH_RECEIPT'], ['CASH', 'CASH', 'BANK_RECEIPT'], ['BANK', 'BANK', 'CASH_RECEIPT'],
    [undefined, 'CASH'], ['BANK', 'CASH'], ['CARD', 'CASH'], ['CASH', 'BANK'], ['CASH', 'OTHER']] as const) {
    const tx = {
      accountingCustomerProfile: { findUnique: async () => ({ id: 'profile', legalEntityId: 'company' }) },
      accountingTreasuryTransaction: { findUnique: async () => null },
      accountingFinancialAccount: { findUnique: async () => ({ kind, legalEntityId: 'company', currency: 'IRR', activeFrom: new Date('2026-01-01') }) },
    } as unknown as Prisma.TransactionClient;
    await assert.rejects(recordCustomerReceiptPrisma(tx, {
      componentKind, profileId: 'profile', bookId: 'book', fiscalYearId: 'year', periodId: 'period', amountRials: 10n,
      financialAccountId: 'account', bankAccountLedgerId: 'asset', customerAdvanceLedgerId: 'advance', occurredAt: new Date('2026-10-01'),
      source: { type: sourceType ?? 'CUSTOMER_ACCOUNT_RECEIPT', id: 'receipt', version: 1, payload: {} }, actor: { id: 'user', profile: 'ACCOUNTANT' },
      idempotencyKey: 'receipt-key', correlationId: 'receipt',
    }), { code: 'FINANCIAL_ACCOUNT_INVALID' });
  }
});

test('retrying a legacy direct cash witness returns the original bank posting unchanged', async () => {
  const occurredAt = new Date('2026-10-01');
  const source = { type: 'CASH_RECEIPT', id: 'legacy', version: 1, payload: {} };
  const prior = {
    id: 'legacy-receipt', profileId: 'profile', contractId: null, financialAccountId: 'account', amountRials: 10n,
    sourceType: source.type, sourceId: source.id, sourceVersion: 1, sourceHash: hashCustomerTreasuryEvidence(source.payload),
    occurredAt, componentKind: 'BANK', receiptGroupId: null, checkInstrumentId: null, sourceAssetLedgerId: null, postedVoucherId: 'voucher',
  };
  const tx = {
    accountingCustomerProfile: { findUnique: async () => ({ id: 'profile' }) },
    accountingTreasuryTransaction: { findUnique: async () => prior },
    accountingLedgerVoucher: { findUnique: async () => ({ bookId: 'book', fiscalYearId: 'year', periodId: 'period', documentDate: occurredAt,
      lines: [{ accountId: 'asset', financialAccountId: 'account' }, { accountId: 'advance' }] }) },
  } as unknown as Prisma.TransactionClient;
  const command = {
    profileId: 'profile', bookId: 'book', fiscalYearId: 'year', periodId: 'period', amountRials: 10n, occurredAt,
    financialAccountId: 'account', bankAccountLedgerId: 'asset', customerAdvanceLedgerId: 'advance',
    source, actor: { id: 'user', profile: 'ACCOUNTANT' as const }, idempotencyKey: 'receipt-key', correlationId: 'receipt',
  };
  const result = await recordCustomerReceiptPrisma(tx, command);
  assert.equal(result.id, 'legacy-receipt');
  assert.equal(result.componentKind, 'BANK');
  await assert.rejects(recordCustomerReceiptPrisma(tx, { ...command, financialAccountId: 'changed' }), { code: 'IDEMPOTENCY_KEY_REUSED' });
});
