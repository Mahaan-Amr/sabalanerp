import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createAccountingLedgerAdministration } from '../accountingLedgerAdministration';
import { createCustomerPostingRulePrisma, projectCustomerAccountPrisma, customerStatementMovements, exportCustomerStatementPrisma } from '../accountingCustomerTreasuryPrisma';
import * as XLSX from 'xlsx';
import { listCustomerWorkspaceAccounts, readCustomerWorkspace, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } from '../accountingCustomerWorkspace';
import { listPostedTrialBalance } from '../accountingLedgerPrismaRepository';
import { attributeCustomerOpening } from '../accountingCustomerOpeningAttribution';
import { customerFinanceFixture } from './customerFinanceFixture';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';
const sourceDatabaseUrl = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;

test('workspace keeps historical warnings without exposing later invoice and receivable edits', { skip: !sourceDatabaseUrl, timeout: 240_000 }, async () => {
  const fixture = await customerFinanceFixture(sourceDatabaseUrl!);
  const { db, actor, common } = fixture;
  try {
    const id = await fixture.customer();
    const customerId = id.slice(9);
    const asOf = new Date(Date.now() - 2000);
    const createdAt = new Date(asOf.getTime() - 1000);
    const updatedAt = new Date(asOf.getTime() + 1000);
    const invoice = await db.accountingFinancialRecord.create({ data: {
      kind: 'INVOICE_CANDIDATE', sourceKind: 'SALES_CONTRACT', status: 'ISSUED', customerId,
      systemInvoiceNumber: 'test-101', systemInvoiceDate: createdAt, amount: '101', createdBy: actor.id, createdAt, updatedAt,
    } });
    const debt = await db.accountingReceivable.create({ data: { customerId, invoiceRecordId: invoice.id,
      originalAmount: '101', paidAmount: '1', remainingAmount: '100', dueDate: common.occurredAt, createdBy: actor.id, createdAt, updatedAt } });
    const read = (at: Date) => readCustomerWorkspace(db, { id, asOf: at, userId: actor.id });
    const prior = await read(asOf);
    assert.deepEqual(prior.financialRecords, []);
    assert.deepEqual(prior.receivables, []);
    assert.deepEqual(prior.reconciliation?.commercial.filter(row => row.flags.includes('HISTORY_UNAVAILABLE'))
      .map(row => row.itemId).sort(), [invoice.id, debt.id].sort());
    const current = await read(updatedAt);
    assert.equal(current.financialRecords[0]?.id, invoice.id);
    assert.equal(current.receivables[0]?.id, debt.id);
  } finally { await fixture.close(); }
});

test('a documented manual opening posts 280,000 rials once with direct customer finance access', { skip: !sourceDatabaseUrl, timeout: 240_000 }, async () => {
  const fixture = await customerFinanceFixture(sourceDatabaseUrl!);
  const { db, book, year, common, actor, receivable } = fixture;
  try {
    const id = await fixture.customer();
    const clearing = await createAccountingLedgerAdministration(db).createAccount({
      bookId: book.id, codeSchemeId: book.codeSchemes[0].id, code: '101002', titlePersian: 'واسط انتقال افتتاحیه',
      level: 'MOIN', normalSide: 'DEBIT', statementRole: 'ASSET', parentId: receivable.parentId!,
      currencyBehavior: 'BASE_ONLY', effectiveFrom: year.startsAt, actorId: actor.id,
    });
    const read = () => readCustomerWorkspace(db, { id, asOf: new Date(), userId: actor.id, openingBasisAt: common.occurredAt });
    const invoice = await db.accountingFinancialRecord.create({ data: {
      kind: 'INVOICE_CANDIDATE', sourceKind: 'SALES_CONTRACT', status: 'ISSUED', customerId: id.slice(9),
      systemInvoiceNumber: 'test-101', systemInvoiceDate: common.occurredAt, amount: '101', createdBy: actor.id,
    } });
    const legacy = await db.accountingReceivable.create({ data: { customerId: id.slice(9), invoiceRecordId: invoice.id,
      originalAmount: '101', paidAmount: '1', remainingAmount: '100', dueDate: common.occurredAt, createdBy: actor.id } });
    const matching = await db.accountingFinancialRecord.create({ data: {
      kind: 'INVOICE_CANDIDATE', sourceKind: 'SALES_CONTRACT', status: 'ISSUED', customerId: id.slice(9),
      systemInvoiceNumber: 'test-280001', systemInvoiceDate: common.occurredAt, amount: '280001', createdBy: actor.id,
    } });
    const paid = await db.accountingReceivable.create({ data: { customerId: id.slice(9), invoiceRecordId: matching.id,
      originalAmount: '280001', paidAmount: '1', remainingAmount: '280000', dueDate: common.occurredAt, createdBy: actor.id } });
    const before = await read();
    assert.equal(before.profile, null);
    assert.equal(before.reconciliation?.recognition.find(row => row.itemId === legacy.id)?.status, 'UNPROVEN');
    const opening = {
      ...common, kind: 'OPENING' as const, amountRials: 280_000n, counterAccountId: clearing.id,
      reference: 'Sepidar customer statement', idempotencyKey: randomUUID(), openingReview: {
        expectedSnapshotHash: before.openingSnapshotHash!, identityConfirmed: true, totalConfirmed: true,
        lines: [{ key: 'opening', kind: 'RECEIVABLE' as const, amountRials: 280_000n, reference: 'Reviewed balance', existingSourceIds: [] }],
      },
    };

    await assert.rejects(recordCustomerAccountOperation(db, id, { ...opening, counterAccountId: receivable.id }), { code: 'COUNTER_ACCOUNT_REQUIRED' });
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...opening, actor: { ...actor, profile: 'VIEWER' } }), { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    await assert.rejects(recordCustomerAccountOperation(db, id, {
      ...opening, openingReview: { ...opening.openingReview, expectedSnapshotHash: 'a'.repeat(64) },
    }), { code: 'OPENING_REVIEW_INVALID' });
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...opening,
      openingReview: { ...opening.openingReview, lines: ['a', 'b'].map(key => ({
        ...opening.openingReview.lines[0], key, financialRecordId: matching.id, amountRials: 140_000n,
      })) },
    }), { code: 'OPENING_REVIEW_INVALID' });
    assert.equal((await read()).openingReview, null);

    const [posted, concurrentRetry] = await Promise.all([
      recordCustomerAccountOperation(db, id, opening), recordCustomerAccountOperation(db, id, opening),
    ]);
    assert.ok(posted.voucherId);
    assert.deepEqual(concurrentRetry, posted);
    assert.deepEqual(await recordCustomerAccountOperation(db, posted.profileId, opening), posted);
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...opening, amountRials: 281_000n }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...opening, idempotencyKey: randomUUID() }), { code: 'OPENING_ALREADY_RECORDED' });
    const after = await read();
    assert.equal(after.netBalanceRials, 280_000n);
    assert.deepEqual(after.reconciliation?.recognition.find(row => row.itemId === legacy.id), {
      status: 'UNPROVEN', itemId: legacy.id, voucherId: null, invoiceNumber: 'test-101',
      originalRials: 101n, ledgerRials: null, remainingRials: 100n,
    });
    assert.deepEqual(after.reconciliation?.recognition.filter(row => row.voucherId), [{
      status: 'UNPROVEN', itemId: after.activityItems[0].id, voucherId: posted.voucherId,
      invoiceNumber: null, originalRials: 280_000n, ledgerRials: 280_000n, remainingRials: 280_000n,
    }]);
    const linked = await read();
    await attributeCustomerOpening(db, id, { lineKey: 'opening', expectedSequence: 0,
      expectedSnapshotHash: linked.openingSnapshotHash!, financialRecordId: invoice.id, reason: 'درخواست بررسی مغایرت مبلغ',
      reference: 'test-101', confirmed: true, idempotencyKey: randomUUID(), actor });
    assert.equal((await read()).reconciliation?.recognition.find(row => row.itemId === legacy.id)?.status, 'CONFLICT');
    await attributeCustomerOpening(db, id, { lineKey: 'opening', expectedSequence: 1,
      expectedSnapshotHash: (await read()).openingSnapshotHash!, financialRecordId: matching.id, reason: 'اصلاح انتساب به مانده مستند',
      reference: 'test-280001', confirmed: true, idempotencyKey: randomUUID(), actor });
    assert.equal((await read()).reconciliation?.recognition.find(row => row.itemId === paid.id)?.status, 'EXACT');
    assert.equal(after.openingReview?.transferRials.toString(), '280000');
    assert.deepEqual(after.openItems.map(item => item.originalRials), [280_000n]);
    const trial = await listPostedTrialBalance(db, { bookId: book.id, fiscalYearId: year.id });
    assert.equal(trial.find(row => row.accountId === clearing.id)?.creditRials.toString(), '280000');
    assert.equal(trial.find(row => row.accountId === receivable.id)?.debitRials.toString(), '280000');
  } finally { await fixture.close(); }
});

test('customer workspace: exact balances, immutable history, refund limits and CRM-only accounts', { skip: !sourceDatabaseUrl, timeout: 240_000 }, async () => {
  const temporary = await createTemporaryConcurrencyDatabase({ repositoryRoot: path.resolve(process.cwd(), '..'), sourceDatabaseUrl: sourceDatabaseUrl!, migrateEmptySchema: true });
  const db = temporary.client();
  try {
    const actor = { id: 'workspace-accountant', profile: 'ACCOUNTANT' as const };
    const administration = createAccountingLedgerAdministration(db);
    const entity = await administration.setup({ legalEntity: { code: 'workspace-test', namePersian: 'شرکت آزمون', activeFrom: new Date('2026-01-01') }, book: { code: 'primary', namePersian: 'دفتر اصلی' }, scheme: { groupLength: 1, kolLength: 2, moinLength: 3 }, actorId: actor.id });
    const book = entity.books[0]; const scheme = book.codeSchemes[0];
    const year = await administration.createFiscalYear({ bookId: book.id, code: '2026', titlePersian: 'سال آزمون', actorId: actor.id, startsAt: new Date('2026-01-01'), endsAt: new Date('2026-12-31T23:59:59.999Z'), periods: [{ code: '1', titlePersian: 'دوره آزمون', sequence: 1, isAdjustment: false, startsAt: new Date('2026-01-01'), endsAt: new Date('2026-12-31T23:59:59.999Z') }] });
    const makeAccount = async (code: string, title: string, party = false, financial = false, statementRole: 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' = 'ASSET', normalSide: 'DEBIT' | 'CREDIT' = 'DEBIT') => {
      const common = { bookId: book.id, codeSchemeId: scheme.id, normalSide, statementRole, currencyBehavior: 'BASE_ONLY' as const, effectiveFrom: year.startsAt, actorId: actor.id };
      const group = await administration.createAccount({ ...common, code, titlePersian: `${title} گروه`, level: 'GROUP' });
      const kol = await administration.createAccount({ ...common, code: `${code}01`, titlePersian: `${title} کل`, parentId: group.id, level: 'KOL' });
      return administration.createAccount({ ...common, code: `${code}01001`, titlePersian: title, parentId: kol.id, level: 'MOIN', partyRequirement: party ? 'REQUIRED' : 'FORBIDDEN', financialAccountRequirement: financial ? 'REQUIRED' : 'FORBIDDEN' });
    };
    const [receivable, advance, bank, counter, tax, inventory, cost] = await Promise.all([makeAccount('1', 'دریافتنی', true), makeAccount('2', 'پیش‌دریافت', true, false, 'LIABILITY', 'CREDIT'), makeAccount('3', 'بانک', false, true), makeAccount('4', 'حساب مقابل', false, false, 'REVENUE', 'CREDIT'), makeAccount('5', 'مالیات', false, false, 'LIABILITY', 'CREDIT'), makeAccount('6', 'موجودی'), makeAccount('7', 'بهای تمام‌شده', false, false, 'EXPENSE')]);
    const rule = await createCustomerPostingRulePrisma(db, { legalEntityId: entity.id, code: 'default', version: 1, receivableAccountId: receivable.id, customerAdvanceAccountId: advance.id, bankClearingAccountId: bank.id, revenueAccountId: counter.id, outputTaxAccountId: tax.id, inventoryAccountId: inventory.id, costAccountId: cost.id, effectiveFrom: year.startsAt, actor: { ...actor, profile: 'ACCOUNTING_MANAGER' } });
    const financial = await administration.createFinancialAccount({ legalEntityId: entity.id, kind: 'BANK', titlePersian: 'بانک آزمون', currency: 'IRR', activeFrom: year.startsAt, actorId: actor.id });
    const customer = await db.crmCustomer.create({ data: { firstName: 'مشتری', lastName: 'خاص', trustCategory: 'SPECIAL' } });
    await db.crmCustomer.create({ data: { firstName: 'مشتری', lastName: 'بدون گردش' } });
    const id = `customer:${customer.id}`;
    const initial = await readCustomerWorkspace(db, { id, asOf: new Date(), userId: actor.id });
    assert.equal(initial.netBalanceRials, 0n); assert.equal(initial.profile, null);
    assert.equal(await db.accountingCustomerProfile.count(), 0, 'reading must not provision a profile');
    const list = await listCustomerWorkspaceAccounts(db, { asOf: new Date(), pageSize: 1 });
    assert.equal(list.total, 2); assert.equal(list.items.length, 1);
    const common = { periodId: year.periods[0].id, postingRuleId: rule.id, counterAccountId: counter.id, occurredAt: new Date('2026-10-01'), reason: 'ثبت مالی با مستندات آزمون', reference: 'نامه شماره یک', confirmed: true, actor };
    const debit = { ...common, kind: 'DEBIT' as const, amountRials: 1000n, idempotencyKey: randomUUID() };
    const result = await recordCustomerAccountOperation(db, id, debit);
    assert.deepEqual(await recordCustomerAccountOperation(db, id, debit), result);
    const profileId = result.profileId;
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...debit, amountRials: 2000n }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...common, kind: 'DEBIT', amountRials: 10n, idempotencyKey: randomUUID(), actor: { ...actor, profile: 'VIEWER' } }), /مجوز/);
    const receipt = await recordCustomerWorkspaceTreasury(db, id, { ...common, occurredAt: new Date('2026-10-02'), kind: 'RECEIPT', amountRials: 600n, bankLedgerId: bank.id, financialAccountId: financial.id, idempotencyKey: randomUUID(), allocations: [] });
    const receiptId = (receipt as { id: string }).id;
    let projected = await projectCustomerAccountPrisma(db, { profileId, asOf: new Date() });
    assert.equal(projected.receivableRials - projected.unallocatedCreditRials, 400n);
    assert.equal(projected.activityItems[0].occurredAt.toISOString(), '2026-10-01T00:00:00.000Z');
    assert.deepEqual(customerStatementMovements(projected).map(row => row.balance), ['1000', '400']);
    const exported = await exportCustomerStatementPrisma(db, { profileId, asOf: new Date(), format: 'xlsx', actorId: actor.id });
    const workbook = XLSX.read(exported.bytes);
    const measures = XLSX.utils.sheet_to_json<Record<string,string>>(workbook.Sheets['شاخص‌ها']);
    assert.equal(measures.length,11);
    assert.equal(measures.find(row=>row['شاخص']==='مجموع دریافت‌ها')?.['ریال'],'600');
    assert.equal(measures.find(row=>row['شاخص']==='مانده خالص دفتر')?.['ریال'],'400');
    const rows = XLSX.utils.sheet_to_json<Record<string, string>>(workbook.Sheets[workbook.SheetNames[0]]);
    assert.deepEqual(rows.map(row => row['مانده']), ['۱۰۰', '۴۰']);
    const period = await exportCustomerStatementPrisma(db, { profileId, asOf: new Date(), from: new Date('2026-10-02'),
      through: new Date('2026-10-02T23:59:59.999Z'), format: 'xlsx', actorId: actor.id });
    const statement = XLSX.read(period.bytes);
    const details = XLSX.utils.sheet_to_json<Record<string, string>>(statement.Sheets[statement.SheetNames[0]]);
    const [totals] = XLSX.utils.sheet_to_json<Record<string, string>>(statement.Sheets[statement.SheetNames[1]]);
    assert.equal(details.length, 1);
    assert.ok(details[0]['رسید']);
    assert.equal(totals['مانده اول دوره'], '۱۰۰');
    assert.equal(totals['مانده پایان دوره'], '۴۰');
    assert.equal(totals['مانده دفتر پایان دوره'],'۴۰');
    if (process.env.CUSTOMER_WORKSPACE_QA_OUTPUT) {
      const output = process.env.CUSTOMER_WORKSPACE_QA_OUTPUT;
      await mkdir(output, { recursive: true });
      await writeFile(path.join(output, 'customer-statement.xlsx'), exported.bytes);
      const pdf = await exportCustomerStatementPrisma(db, { profileId, asOf: new Date(), format: 'pdf', actorId: actor.id });
      assert.equal(pdf.bytes.subarray(0, 4).toString(), '%PDF');
      await writeFile(path.join(output, 'customer-statement.pdf'), pdf.bytes);
    }
    const item = projected.openItems[0];
    // Consumption cannot precede the receipt's accounting date.
    common.occurredAt = new Date('2026-10-02');
    const allocate = { ...common, kind: 'ALLOCATION' as const, amountRials: 0n, receiptId, idempotencyKey: randomUUID(), allocations: [{ openItemId: item.id, amountRials: 300n }] };
    const allocation = await recordCustomerWorkspaceTreasury(db, id, allocate);
    await assert.rejects(recordCustomerWorkspaceTreasury(db, id, { ...allocate, idempotencyKey: randomUUID(), allocations: [allocate.allocations[0], allocate.allocations[0]] }), /یک بار/);
    const refund = { ...common, kind: 'REFUND' as const, amountRials: 100n, receiptId, financialAccountId: financial.id, bankLedgerId: bank.id, idempotencyKey: randomUUID() };
    await recordCustomerAccountOperation(db, id, refund);
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...refund, amountRials: 201n, idempotencyKey: randomUUID() }), /قابل استرداد/);
    await assert.rejects(recordCustomerWorkspaceTreasury(db, id, { ...allocate, idempotencyKey: randomUUID(), allocations: [{ openItemId: item.id, amountRials: 201n }] }), /مانده دریافت/);
    projected = await projectCustomerAccountPrisma(db, { profileId, asOf: new Date() });
    assert.equal(projected.receivableRials, 700n); assert.equal(projected.unallocatedCreditRials, 200n);
    const adjust = { ...common, kind: 'SET_BALANCE' as const, amountRials: 450n, expectedBalanceRials: 500n, idempotencyKey: randomUUID() };
    await recordCustomerAccountOperation(db, id, adjust);
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...adjust, idempotencyKey: randomUUID() }), /مانده مشتری تغییر/);
    await recordCustomerAccountOperation(db, id, { ...common, kind: 'CREDIT', amountRials: 150n, idempotencyKey: randomUUID() });
    projected = await projectCustomerAccountPrisma(db, { profileId, asOf: new Date() });
    const credit = projected.openItems.find(row => row.kind === 'CREDIT' && row.originalRials === 150n)!;
    await recordCustomerAccountOperation(db, id, { ...refund, receiptId: undefined, creditItemId: credit.id, amountRials: 100n, idempotencyKey: randomUUID() });
    projected = await projectCustomerAccountPrisma(db, { profileId, asOf: new Date() });
    assert.equal(projected.openItems.find(row => row.id === credit.id)?.remainingRials, 50n);
    assert.equal(projected.receivableRials - projected.unallocatedCreditRials, 400n);
    await recordCustomerWorkspaceTreasury(db, id, { ...common, actor: { ...actor, profile: 'ACCOUNTING_MANAGER' as const }, kind: 'REVERSE_ALLOCATION', amountRials: 0n, allocationId: (allocation as { id: string }).id, allocations: [], idempotencyKey: randomUUID() });
    projected = await projectCustomerAccountPrisma(db, { profileId, asOf: new Date() });
    assert.equal(projected.receivableRials - projected.unallocatedCreditRials, 400n);
    assert.equal(projected.activityItems.find(row => row.id === item.id)?.originalRials, 1000n);
    assert.equal(customerStatementMovements(projected).at(-1)?.balance, '400');
    await db.accountingCheckInstrument.create({ data: { legalEntityId: entity.id, profileId, direction: 'INBOUND', serialNumber: 'check-workspace', bankName: 'بانک آزمون', amountRials: '500', dueAt: new Date('2026-10-04'), status: 'BOUNCED', evidenceHash: 'test-evidence', createdBy: actor.id } });
    const workspace = await readCustomerWorkspace(db, { id, asOf: new Date(), userId: actor.id });
    assert.equal(workspace.treasuryChecks.length, 1);
    assert.equal(workspace.treasuryChecks[0].status, 'BOUNCED');
    assert.deepEqual(workspace.treasuryChecks[0].events, []);
    assert.equal(workspace.netBalanceRials, 400n);
    const openingLedgerLine = await db.accountingLedgerLine.findFirstOrThrow();
    const openingAt = new Date('2026-03-21T00:00:00Z');
    const returnAt = new Date('2026-06-13T00:00:00Z');
    const imported = await db.accountingCheckInstrument.create({ data: {
      legalEntityId: entity.id, profileId, direction: 'RECEIVABLE', serialNumber: 'opening-returned', bankName: 'بانک آزمون',
      amountRials: '500', dueAt: returnAt, status: 'RETURNED', evidenceHash: 'test-opening-evidence', createdBy: actor.id,
      createdAt: new Date('2026-11-26T00:00:00Z'), events: { create: [
        { sequence: 1, eventType: 'RECEIVED', occurredAt: openingAt, actorId: actor.id, evidence: {}, evidenceHash: 'test-open' },
        { sequence: 2, eventType: 'RETURNED', occurredAt: returnAt, actorId: actor.id, evidence: {}, evidenceHash: 'test-return' },
      ] },
    }, include: { events: { where: { sequence: 1 } } } });
    await db.accountingSepidarOpeningCheque.create({ data: {
      bookId: book.id, sourceInstrumentId: 'opening-returned', sourceOpeningLineId: 'source-opening-line',
      amountRials: '500', openingLedgerLineId: openingLedgerLine.id, instrumentId: imported.id, openingEventId: imported.events[0].id,
      snapshotSha256: '1'.repeat(64), planSha256: '2'.repeat(64),
    } });
    const asOf = async (at: Date) => (await readCustomerWorkspace(db, { id, asOf: at, userId: actor.id }))
      .treasuryChecks.find(check => check.id === imported.id);
    assert.equal(await asOf(new Date(openingAt.getTime() - 1)), undefined);
    const carrying = await asOf(openingAt);
    assert.equal(carrying?.status, 'RECEIVED');
    assert.equal(carrying?.clearedRials.toString(), '0');
    assert.deepEqual(carrying?.events, [{ sequence: 1 }]);
    const returned = await asOf(returnAt);
    assert.equal(returned?.status, 'RETURNED');
    assert.equal(returned?.receipt, null);
    assert.deepEqual(returned?.events, [{ sequence: 2 }]);
    const trial = await listPostedTrialBalance(db, { bookId: book.id, fiscalYearId: year.id });
    assert.ok(trial.length > 0);
    assert.equal(trial.reduce((sum, row) => sum + BigInt(row.debitRials.toString()), 0n), trial.reduce((sum, row) => sum + BigInt(row.creditRials.toString()), 0n));
    await db.accountingPostingPeriod.update({ where: { id: year.periods[0].id }, data: { status: 'HARD_CLOSED' } });
    const count = await db.accountingLedgerVoucher.count();
    await assert.rejects(recordCustomerAccountOperation(db, id, { ...common, kind: 'DEBIT', amountRials: 10n, idempotencyKey: randomUUID() }), /باز نیست/);
    assert.equal(await db.accountingLedgerVoucher.count(), count);
  } finally { await db.$disconnect(); await temporary.cleanup(); }
});
