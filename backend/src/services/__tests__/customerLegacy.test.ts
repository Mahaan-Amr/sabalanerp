import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { readCustomerReconciliation } from '../customerReconciliation';

const at = new Date('2026-03-10');
const money = (amount: string) => new Prisma.Decimal(amount);
const invoice = {
  id: 'invoice', customerId: 'owner', contractId: 'contract', systemInvoiceNumber: 'I-1',
  systemInvoiceDate: at, kind: 'INVOICE_CANDIDATE', status: 'ISSUED',
  currency: 'تومان', amount: money('10.1'), sepidarAmount: money('10.2'),
} as const;
const debt = {
  id: 'debt', customerId: 'owner', contractId: 'contract', invoiceRecordId: 'invoice',
  originalAmount: money('101'), paidAmount: money('105'), remainingAmount: money('0'),
  currency: 'IRR', status: 'OPEN',
} as const;

test('CRM-only evidence exposes overpayment and Sepidar mismatch without posting or granting credit', async () => {
  const report = await readCustomerReconciliation({} as Prisma.TransactionClient, null, [], 'owner', undefined, at, [invoice], [debt]);
  assert.equal(report?.ledgerRials, null);
  assert.equal(report?.allocatableRials, 0n);
  assert.equal(report?.commercial.length, 1);
  const row = report!.commercial[0];
  assert.equal(row.status, 'CONFLICT');
  assert.equal(row.originalRials, 101n);
  assert.equal(row.paidRials, 105n);
  assert.equal(row.remainingRials, 0n);
  assert.equal(row.invoiceRials, 101n);
  assert.equal(row.sepidarRials, 102n);
  assert.equal(row.overpaidRials, 4n);
  assert.ok(row.flags.includes('OVERPAID'));
  assert.ok(row.flags.includes('BALANCE_MISMATCH'));
  assert.equal(row.verifiedRemainingRials, null);
  assert.ok(row.flags.includes('SEPIDAR_MISMATCH'));
  assert.ok(row.flags.includes('NO_POSTING'));
});

test('invoice without a receivable is visible once and missing evidence never supplies a balance', async () => {
  const report = await readCustomerReconciliation({} as Prisma.TransactionClient, null, [], 'owner', undefined, at,
    [{ ...invoice, sepidarAmount: null }, { ...invoice, id:'foreign', customerId:'other' },
      { ...invoice, id:'future', systemInvoiceDate:new Date('2027-01-01') },
      { ...invoice, id:'gone', status:'VOIDED' }], []);
  assert.deepEqual(report?.commercial.map(row => row.itemId), ['invoice']);
  const row = report!.commercial[0];
  assert.equal(row.status, 'UNPROVEN');
  assert.equal(row.paidRials, null);
  assert.equal(row.remainingRials, null);
  assert.ok(row.flags.includes('MISSING_RECEIVABLE'));
});

test('later edits cannot substitute present commercial values into an earlier statement', async () => {
  const later = { updatedAt: new Date('2027-01-01') };
  const report = await readCustomerReconciliation({} as Prisma.TransactionClient, null, [], 'owner', undefined, at,
    [{ ...invoice, ...later }], [{ ...debt, ...later }]);
  assert.equal(report?.commercial[0].status, 'UNPROVEN');
  assert.equal(report?.commercial[0].paidRials, null);
  assert.equal(report?.commercial[0].sepidarRials, null);
  assert.ok(report?.commercial[0].flags.includes('HISTORY_UNAVAILABLE'));
});

test('one opening proves a single balance and ambiguous duplicates cannot reuse the evidence', async () => {
  const line = { debitRials: money('100'), creditRials: null };
  const tx = {
    accountingCustomerPostingRule: { findMany: async () => [{receivableAccountId: 'control', customerAdvanceAccountId: 'advance'}] },
    accountingLedgerLine: { findMany: async ({where}: {where: {partyId?: string}}) => where.partyId
      ? [{ ...line, id: 'line', voucherId: 'voucher', voucher: { documentDate: at, referenceNumber: 'opening' } }] : [] },
    accountingLedgerVoucher: { findMany: async () => [{ id: 'voucher', documentDate: at, status: 'POSTED',
      sourceType: 'CUSTOMER_ACCOUNT_OPERATION', lines: [line] }] },
  } as unknown as Prisma.TransactionClient;
  const account = {
    profile: { legalEntityId: 'owner', accountingPartyId: 'party' }, receipts: [], refunds: [], creditAllocations: [],
    debitOpenRials: 100n, standaloneCreditRials: 0n, unallocatedCreditRials: 0n,
    activityItems: [{ id: 'posted', kind: 'RECEIVABLE', sourceKind: 'OPENING', openingLineKey: 'key',
      ledgerVoucherId: 'voucher', financialRecordId: 'invoice', originalRials: 100n, remainingRials: 100n }],
  } as unknown as Parameters<typeof readCustomerReconciliation>[1];
  const paid = { ...debt, paidAmount: money('1'), remainingAmount: money('100') };
  const read = (debts: Parameters<typeof readCustomerReconciliation>[7]) => readCustomerReconciliation(tx, account, [], 'owner', 'book', at,
    [{ ...invoice, sepidarAmount: money('10.1') }], debts);
  const clean = await read([paid]);
  assert.equal(clean?.commercial[0].status, 'EXACT');
  assert.equal(clean?.commercial[0].verifiedRemainingRials, 100n);
  assert.equal(clean?.ledgerRials, 100n);
  assert.deepEqual(clean?.issues, []);
  const duplicate = await read([paid, { ...paid, id: 'copy' }]);
  assert.equal(duplicate?.ledgerRials, 100n);
  assert.deepEqual(duplicate?.commercial.map(row => row.status), ['CONFLICT', 'CONFLICT']);
  assert.deepEqual(duplicate?.commercial.map(row => row.verifiedRemainingRials), [null, null]);
});

test('one posting cannot prove two claims by record id and invoice number in either order', async () => {
  const tx = {
    accountingCustomerPostingRule: { findMany: async () => [{receivableAccountId: 'control', customerAdvanceAccountId: 'advance'}] },
    accountingLedgerLine: { findMany: async () => [] },
    accountingLedgerVoucher: { findMany: async () => [{ id: 'voucher', documentDate: at, status: 'POSTED',
      sourceType: 'CONTROL_TRANSFER', sourceId: 'dispatch', sourceVersion: 1, lines: [{ debitRials: money('101') }] }] },
  } as unknown as Prisma.TransactionClient;
  const account = {
    profile: { legalEntityId: 'owner', accountingPartyId: 'party' }, receipts: [], refunds: [], creditAllocations: [],
    debitOpenRials: 100n, standaloneCreditRials: 0n, unallocatedCreditRials: 0n,
    activityItems: [{ id: 'posted', kind: 'RECEIVABLE', sourceKind: 'CONTROL_TRANSFER', invoiceId: 'dispatch',
      controlEvidence: { id: 'dispatch', version: 1 }, invoiceNumber: 'I-2', contractId: invoice.contractId,
      ledgerVoucherId: 'voucher', financialRecordId: 'invoice', originalRials: 101n, remainingRials: 100n }],
  } as unknown as Parameters<typeof readCustomerReconciliation>[1];
  const a = { ...invoice, sepidarAmount: invoice.amount };
  const b = { ...a, id: 'other', systemInvoiceNumber: 'I-2' };
  const paid = { ...debt, paidAmount: money('1'), remainingAmount: money('100') };
  for (const invoices of [[a,b], [b,a], [a], [b]]) {
    const debts = invoices.map(row => ({ ...paid, id: 'debt-' + row.id, invoiceRecordId: row.id }));
    const result = await readCustomerReconciliation(tx, account, [], 'owner', 'book', at, invoices, debts);
    assert.equal(result?.commercial.length, invoices.length);
    for (const row of result!.commercial) {
      assert.equal(row.status, 'CONFLICT');
      assert.ok(row.flags.includes(invoices.length === 2 ? 'AMBIGUOUS' : 'SOURCE_MISMATCH'));
      assert.equal(row.verifiedRemainingRials, null);
      assert.equal(row.ledgerRials, null);
      assert.equal(row.linkedItemId, null);
    }
    assert.equal(result?.recognition.filter(row => row.voucherId === 'voucher').length, 1);
    assert.equal(result?.recognition.find(row => row.itemId === 'posted')?.status, 'CONFLICT');
  }
});

test('statement exports warn even when there are no posted movements and do not add commercial amounts', async () => {
  const report = await readCustomerReconciliation({} as Prisma.TransactionClient, null, [], 'owner', undefined, at, [invoice], [debt]);
  const { customerStatement, statementHtml, statementWorkbook } = await import('../customerStatement');
  const statement = customerStatement('مشتری', [], { asOf: at }, {
    at: at.toISOString(), ledgerClosing: '0', measures: [], commercial: report!.commercial,
  });
  assert.equal(statement.closing, '0');
  assert.equal(statement.rows.length, 0);
  assert.match(statementHtml(statement), /۱ سابقه تجاری نیازمند بررسی/);
  const xlsx = await import('xlsx');
  const book = xlsx.read(statementWorkbook(statement));
  assert.match(xlsx.utils.sheet_to_csv(book.Sheets['خلاصه تومانی']), /۱ سابقه تجاری نیازمند بررسی/);
});

test('equal fractional rial sources require a precision decision, not a Sepidar discrepancy', async () => {
  const record = { ...invoice, currency: 'IRR', amount: money('120.25'), sepidarAmount: money('120.25') };
  const report = await readCustomerReconciliation({} as Prisma.TransactionClient, null, [], 'owner', undefined, at, [record], []);
  const row = report!.commercial[0];
  assert.ok(row.flags.includes('UNREPRESENTABLE_AMOUNT'));
  assert.ok(!row.flags.includes('SEPIDAR_MISMATCH'));
  assert.equal(row.invoiceRials, null);
  assert.equal(row.verifiedRemainingRials, null);
});
