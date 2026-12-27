import { prepareCustomerAllocationIntent } from '../accountingCustomerAllocationIntent';
import * as XLSX from 'xlsx';
import { exportCustomerStatementPrisma, provisionCustomerAccountingProfile, createControlTransferPolicyPrisma, recognizeCustomerSalePrisma, createAccountingTaxRulePrisma } from '../accountingCustomerTreasuryPrisma';
import { hashCustomerTreasuryEvidence } from '../accountingCustomerTreasury';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture, signedCustomerContract } from './customerFinanceFixture';
import { readCustomerWorkspace, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('pre-maturity bank transfer and multiple replacement cheques retire exposure once in stages', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const id = await f.customer();
    const read = () => readCustomerWorkspace(f.db, { id, asOf: new Date(), userId: f.actor.id });
    const post = (command: Parameters<typeof recordCustomerWorkspaceTreasury>[2]) => recordCustomerWorkspaceTreasury(f.db, id, command);
    const receive = async (amountRials: bigint, serial?: string) => {
      const row = { key: randomUUID(), amountRials, financialAccountId: f.financial.id };
      await post({ ...f.common, kind: 'RECEIPT', amountRials, idempotencyKey: randomUUID(), allocations: [], parts: [
        serial ? { ...row, kind: 'CHECK', ledgerAccountId: f.checks.id,
          check: { serialNumber: serial, bankName: 'بانک', dueAt: new Date('2026-12-30') } }
          : { ...row, kind: 'BANK', ledgerAccountId: f.bank.id },
      ] });
      return (await read()).receipts.find(r => r.amountRials === amountRials)!;
    };
    await recordCustomerAccountOperation(f.db, id, { ...f.common, kind: 'DEBIT', amountRials: 5000n, idempotencyKey: randomUUID() });
    const original = await receive(5000n, 'original');
    const dated = await readCustomerWorkspace(f.db, { id, asOf: new Date('2026-10-10'), userId: f.actor.id });
    const uncollected = dated.measures.find(row => row.key === 'uncollected')!;
    assert.equal(uncollected.amountRials, '5000');
    assert.equal(uncollected.rows[0].checkInstrumentId, original.checkInstrumentId);
    const exported = await exportCustomerStatementPrisma(f.db, { profileId: dated.profile!.id,
      asOf: new Date('2026-10-10'), actorId: f.actor.id, format: 'xlsx' });
    const details = XLSX.read(exported.bytes).Sheets['گردش شاخص‌ها'];
    const rows = XLSX.utils.sheet_to_json<Record<string, string>>(details);
    const cheque = rows.find(row => row['شاخص'] === uncollected.label && row['چک'] === original.checkInstrumentId);
    assert.equal(cheque?.['ریال'], '5000');
    assert.equal(cheque?.['تومان'], '۵۰۰');
    const debt = (await read()).openItems[0];
    await post({ ...f.common, kind: 'ALLOCATION', receiptId: original.id, amountRials: 0n,
      idempotencyKey: randomUUID(), allocations: [{ openItemId: debt.id, amountRials: 5000n }] });
    const transfer = await receive(1234n);
    const first = { ...f.common, kind: 'CHECK_REPLACE' as const, receiptId: original.id, amountRials: 1234n, expectedSequence: 1,
      disposition: 'HELD' as const, idempotencyKey: randomUUID(), allocations: [], replacements: [{ receiptId: transfer.id, amountRials: 1234n }] };
    await assert.rejects(post({ ...first, actor: { ...f.actor, profile: 'VIEWER' } }), { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    const saved = await post(first);
    assert.deepEqual(await post(first), saved);
    const partial = await read();
    assert.equal(partial.netBalanceRials, 0n);
    assert.equal(partial.treasuryChecks[0].replacedRials, 1234n);
    assert.equal(partial.treasuryChecks[0].status, 'RECEIVED');
    const a = await receive(2000n, 'next1'), b = await receive(1766n, 'next2');
    await post({ ...first, expectedSequence: 2, idempotencyKey: randomUUID(), amountRials: 3766n, disposition: 'RETURNED',
      replacements: [a,b].map(row => ({ receiptId: row.id, amountRials: row.amountRials })) });
    const final = await read();
    assert.equal(final.treasuryChecks.find(row => row.id === original.checkInstrumentId)?.status, 'REPLACED');
    assert.equal(final.activityItems.find(row => row.id === debt.id)?.remainingRials, 0n);
    assert.equal(final.netBalanceRials, 0n);
    assert.deepEqual(final.reconciliation?.issues, []);
    const x = await receive(3000n, 'unspent-x'), y = await receive(3500n, 'unspent-y');
    const z = await receive(4000n, 'unspent-z');
    const link = (target: string, source: string) => post({ ...first, receiptId: target, amountRials: 1000n,
      idempotencyKey: randomUUID(), replacements: [{ receiptId: source, amountRials: 1000n }] });
    await link(x.id, y.id);
    await link(y.id, z.id);
    await assert.rejects(link(z.id, x.id), { code: 'INVALID_CHECK_REPLACEMENT' });
    const money = await receive(1100n);
    await link(z.id, money.id);
    const fresh = await receive(4500n, 'fresh');
    await assert.rejects(link(fresh.id, money.id), { code: 'INVALID_CHECK_REPLACEMENT' });
    await recordCustomerAccountOperation(f.db, id, { ...f.common, kind: 'DEBIT', amountRials: 1100n, idempotencyKey: randomUUID() });
    const otherDebt = (await read()).openItems.find(row => row.originalRials === 1100n)!;
    await post({ ...f.common, kind: 'ALLOCATION', receiptId: money.id, amountRials: 0n, idempotencyKey: randomUUID(),
      allocations: [{ openItemId: otherDebt.id, amountRials: 1100n }] });
    assert.equal((await read()).activityItems.find(row => row.id === otherDebt.id)?.remainingRials, 0n);
  } finally { await f.close(); }
});

test('mixed destination command settles a real bounced cheque, an invoice and a contract once', { skip: !url, timeout: 300000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const id = await f.customer(), customer = id;
    const customerId = id.slice('customer:'.length);
    const db = f.db;
    await db.user.create({ data: { id: f.actor.id, username: f.actor.id, email: 'advance@example.invalid',
      password: 'no-login', firstName: 'Test', lastName: 'Accountant', role: 'ADMIN' } });
    const department = await db.department.create({ data: { name: randomUUID(), namePersian: 'آزمون' } });
    const contract = await signedCustomerContract(f, customer, department.id);
    await provisionCustomerAccountingProfile(f.db, { legalEntityId: f.book.legalEntityId, relationshipId: contract.id, relationshipVersion: 1,
      partySourceId: customerId, displayName: 'مشتری', approvedAt: f.common.occurredAt, evidence: { contractId: contract.id }, actor: f.actor });
    const manager = { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const };
    const policy = await createControlTransferPolicyPrisma(f.db, { contractId: contract.id, version: 1, carriage: 'CONTRACTUAL_EXCEPTION', recognitionPoint: 'EXPLICIT_EXCEPTION',
      exceptionReason: 'شرط اقتصادی تأییدشده برای آزمون', exceptionTerms: [{ productRowId: 'row', quantity: '1', netRials: '4000', costRials: '0' }],
      exceptionOccurredAt: new Date('2026-10-03'), effectiveFrom: new Date('2026-01-01'), actor: manager });
    const evidence = { id: policy.id, version: 1, type: 'CONTRACTUAL_EXCEPTION', occurredAt: new Date('2026-10-03'), contractId: contract.id, contractVersion: 1, productRows: [{ id: 'row', quantity: '1' }] };
    const command: Parameters<typeof recognizeCustomerSalePrisma>[1] = { bookId: f.book.id, fiscalYearId: f.year.id, periodId: f.common.periodId, contractId: contract.id, contractVersion: 1,
      partySourceId: customerId, partyDisplayName: 'مشتری', commercialInvoiceNumber: 'old-300-paid-100', transferredAt: new Date('2026-10-03'), dueAt: f.common.occurredAt,
      policy: { id: policy.id, version: 1, carriage: 'CONTRACTUAL_EXCEPTION', recognitionPoint: 'EXPLICIT_EXCEPTION' }, evidence: { ...evidence, hash: hashCustomerTreasuryEvidence(evidence) },
      lines: [{ id: 'row', productRowId: 'row', description: 'فاکتور قدیمی', quantity: '1', netRials: 4000n, taxRials: 0n, costRials: 0n,
        taxRule: { id: 'exempt', version: 1, citation: 'قاعده معافیت آزمون', rateBasisPoints: 0, exempt: true } }],
      accounts: { receivable: f.rule.receivableAccountId, revenue: f.rule.revenueAccountId, outputTax: f.rule.outputTaxAccountId, inventory: f.rule.inventoryAccountId, cost: f.rule.costAccountId },
      postingRule: { id: f.rule.id, version: 1 }, actor: f.actor, idempotencyKey: randomUUID(), correlationId: randomUUID(),
    };
    await createAccountingTaxRulePrisma(f.db, { legalEntityId: f.book.legalEntityId, code: 'exempt', version: 1, effectiveFrom: f.year.startsAt, citation: 'قاعده معافیت آزمون', invoiceType: 'SALE', invoicePattern: 'ORIGINAL', exempt: true, exemptionReason: 'معافیت فقط برای آزمون یکپارچه', rateBasisPoints: 0, allocationRule: 'PER_LINE', roundingRule: 'HALF_UP_IRR', actor: manager });
    assert.equal((await recognizeCustomerSalePrisma(db, command)).kind, 'POSTED');
    const read = () => readCustomerWorkspace(db, { id, asOf: new Date(), userId: f.actor.id });
    const post = (body: Parameters<typeof recordCustomerWorkspaceTreasury>[2]) => recordCustomerWorkspaceTreasury(db, id, body);
    const common = { ...f.common, occurredAt: new Date('2026-10-04'), allocations: [] };
    await post({ ...common, kind: 'RECEIPT', amountRials: 3000n, idempotencyKey: randomUUID(), parts: [{
      key: 'original', kind: 'CHECK', financialAccountId: f.financial.id, ledgerAccountId: f.checks.id, amountRials: 3000n,
      check: { serialNumber: 'original', bankName: 'بانک', dueAt: common.occurredAt },
    }] });
    const initial = await read();
    const cheque = initial.receipts[0], invoice = initial.openItems.find(item => item.invoiceId)!;
    await post({ ...common, kind: 'ALLOCATION', amountRials: 0n, receiptId: cheque.id, idempotencyKey: randomUUID(),
      allocations: [{ openItemId: invoice.id, amountRials: 3000n }] });
    await post({ ...common, kind: 'CHECK_SETTLE', receiptId: cheque.id, expectedSequence: 1, amountRials: 0n,
      unpaidRials: 3000n, idempotencyKey: randomUUID(), financialAccountId: f.financial.id });
    const bank = { financialAccountId: f.financial.id, bankLedgerId: f.bank.id };
    const cash = await post({ ...common, ...bank, kind: 'RECEIPT', amountRials: 5000n, idempotencyKey: randomUUID() });
    const before = await read();
    const obligation = before.openItems.find(row => row.sourceKind === 'BOUNCED_CHECK')!;
    assert.equal(obligation.remainingRials, 3000n);
    assert.equal(obligation.checkInstrumentId, cheque.checkInstrumentId);
    const commandBody = { ...common, kind: 'ALLOCATION' as const, amountRials: 0n, idempotencyKey: randomUUID(),
      allocationVersion: before.allocationVersion, sourceAllocations: [{ receiptId: cash.id,
        allocations: [{ openItemId: obligation.id, amountRials: 2000n }, { openItemId: invoice.id, amountRials: 1000n }] }],
      designations: [{ receiptId: cash.id, contractId: contract.id, version: before.contracts[0].advance!.version, amountRials: 500n }] };
    await prepareCustomerAllocationIntent(db, id, commandBody);
    const result = await post(commandBody);
    assert.deepEqual(await post(commandBody), result);
    const after = await read();
    assert.equal(after.openItems.find(item => item.id === obligation.id)?.remainingRials, 1000n);
    assert.equal(after.activityItems.find(item => item.id === invoice.id)?.remainingRials, 0n);
    assert.equal(after.receipts.find(row => row.id === cheque.id)?.allocatedRials, 3000n);
    assert.equal(after.contracts[0].advance?.designatedRials, 500n);
    const settle = (amountRials: bigint) => ({ ...common, kind: 'ALLOCATION' as const, amountRials: 0n,
      idempotencyKey: randomUUID(), receiptId: cash.id, allocations: [{ openItemId: obligation.id, amountRials }] });
    await assert.rejects(post(settle(1001n)), { code: 'OPEN_ITEM_OVER_ALLOCATED' });
    const other = await f.customer();
    const foreign = await recordCustomerWorkspaceTreasury(db, other, { ...common, ...bank, kind: 'RECEIPT',
      amountRials: 1000n, idempotencyKey: randomUUID() });
    await assert.rejects(recordCustomerWorkspaceTreasury(db, other, { ...settle(1000n), receiptId: foreign.id }),
      { code: 'CROSS_CUSTOMER_ALLOCATION' });
    await post(settle(1000n));
    assert.equal((await read()).activityItems.find(row => row.id === obligation.id)?.remainingRials, 0n);
  } finally { await f.close(); }
});
