import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;

test('a new cheque becomes one posted customer receipt and can settle debt before collection', { skip: !url, timeout: 240_000 }, async () => {
  const require = createRequire(path.resolve('src/services/__tests__/accountingCustomerChequeReceipt.integration.test.ts'));
  const admissionPath = require.resolve('../customerSemanticCompatibility');
  const original = require(admissionPath) as typeof import('../customerSemanticCompatibility');
  const entry = require.cache[admissionPath]!;
  let receiptAdmitted = false;
  let lifecycleAdmitted = false;
  entry.exports = { ...original, requireCustomerSourceSharesWithin: async (
    tx: import('@prisma/client').Prisma.TransactionClient, operation?: string,
  ) => {
    if ((receiptAdmitted && operation === 'single-cheque-receipt') || (lifecycleAdmitted && operation === 'single-cheque-lifecycle')) return;
    return original.requireCustomerSourceSharesWithin(tx, operation as Parameters<typeof original.requireCustomerSourceSharesWithin>[1]);
  } };
  const { customerFinanceFixture } = require('./customerFinanceFixture') as typeof import('./customerFinanceFixture');
  const { createReceivableCheckPrisma, recordSingleCustomerChequeReceiptPrisma } =
    require('../accountingCustomerTreasuryPrisma') as typeof import('../accountingCustomerTreasuryPrisma');
  const f = await customerFinanceFixture(url!);
  try {
    const deploymentId = randomUUID();
    const releaseId = randomUUID();
    const commit = 'a'.repeat(40);
    const checksum = 'b'.repeat(64);
    const checkpoint = {
      deploymentId, releaseId, checksum, localVerified: true, remoteVerified: true, restoreVerified: true, manifestReadable: true,
    };
    const decision = {
      format: 'sabalan-customer-cheque-admission/v1', deploymentId, releaseId, buildCommit: commit,
      checkpointSha256: checksum, manifestSha256: 'c'.repeat(64), receipt: true, lifecycle: true,
    };
    await f.db.deploymentOperation.create({ data: {
      id: deploymentId, releaseId, targetCommit: commit, owner: 'fixture', phase: 'RELEASE_STARTED',
      leaseToken: randomUUID(), leaseExpiresAt: new Date(), heartbeatAt: new Date(),
      startedAt: new Date(), checkpointJson: checkpoint,
    } });
    const setDecision = (value: typeof decision) => f.db.$executeRaw`
      UPDATE public.deployment_operations SET "customerChequeAdmission" = ${JSON.stringify(value)}::jsonb WHERE id = ${deploymentId}
    `;
    await setDecision(decision);
    const checkAdmission = (runtime: boolean, requestedCommit = commit) => f.db.$transaction(async tx => {
      if (runtime) await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION sabalan_application_runtime`;
      const [result] = await tx.$queryRaw<Array<{ receipt: boolean; lifecycle: boolean }>>`
        SELECT public.customer_cheque_receipt_runtime_admitted(${requestedCommit}, ${releaseId}) AS receipt,
          public.customer_cheque_lifecycle_runtime_admitted(${requestedCommit}, ${releaseId}) AS lifecycle
      `;
      return result;
    });
    assert.deepEqual(await checkAdmission(true), { receipt: false, lifecycle: false });
    await f.db.deploymentOperation.update({ where: { id: deploymentId }, data: { phase: 'COMPLETED', completedAt: new Date() } });
    assert.deepEqual(await checkAdmission(false), { receipt: false, lifecycle: false });
    assert.deepEqual(await checkAdmission(true, 'd'.repeat(40)), { receipt: false, lifecycle: false });
    assert.deepEqual(await checkAdmission(true), { receipt: true, lifecycle: true });
    await setDecision({ ...decision, receipt: false });
    assert.deepEqual(await checkAdmission(true), { receipt: false, lifecycle: true });
    await setDecision(decision);
    await f.db.deploymentOperation.update({ where: { id: deploymentId }, data: { checkpointJson: { ...checkpoint, remoteVerified: false } } });
    assert.deepEqual(await checkAdmission(true), { receipt: false, lifecycle: false });
    const { listPostedTrialBalance } = require('../accountingLedgerPrismaRepository') as typeof import('../accountingLedgerPrismaRepository');
    const { readCustomerWorkspace, readCustomerWorkspaceContext, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } =
      require('../accountingCustomerWorkspace') as typeof import('../accountingCustomerWorkspace');
    const customer = await f.customer();
    await recordCustomerAccountOperation(f.db, customer, { ...f.common, kind: 'DEBIT', amountRials: 700n, idempotencyKey: randomUUID() });
    const read = () => readCustomerWorkspace(f.db, { id: customer, asOf: new Date(), userId: f.actor.id });
    const receipt = {
      ...f.common, kind: 'RECEIPT' as const, amountRials: 500n, allocations: [],
      financialAccountId: f.financial.id, idempotencyKey: randomUUID(),
      cheque: { assetLedgerId: f.checks.id, serialNumber: '341221', bankName: 'بانک آزمون', sayadId: '0123456789012345', dueAt: new Date('2027-01-03') },
    };
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, receipt), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED' });
    assert.equal((await read()).receipts.length, 0);
    assert.equal(await f.db.accountingCheckInstrument.count(), 0);
    const tryWriter = () => f.db.$transaction(tx => recordSingleCustomerChequeReceiptPrisma(tx, async () => {
      throw new Error('Cheque preparation ran before admission');
    }));
    await assert.rejects(tryWriter(), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED' });
    receiptAdmitted = true;
    await assert.rejects(tryWriter(), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED' });
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, receipt), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED' });
    assert.equal(await f.db.accountingCheckInstrument.count(), 0);
    lifecycleAdmitted = true;
    const [posted, concurrentReplay] = await Promise.all([
      recordCustomerWorkspaceTreasury(f.db, customer, receipt), recordCustomerWorkspaceTreasury(f.db, customer, receipt),
    ]);
    assert.equal(concurrentReplay.id, posted.id);
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...receipt, amountRials: 501n }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...receipt, idempotencyKey: randomUUID() }), { code: 'CHECK_ALREADY_EXISTS' });
    const account = await read();
    assert.equal(account.treasuryChecks.length, 1);
    assert.deepEqual(account.treasuryChecks.map(row => [row.serialNumber, row.status, row.dueAt.toISOString()]), [
      ['341221', 'RECEIVED', '2027-01-03T00:00:00.000Z'],
    ]);
    assert.deepEqual(account.receipts.map(row => [row.id, row.checkInstrumentId, row.occurredAt.toISOString(), row.refundableRials]), [
      [posted.id, account.treasuryChecks[0].id, f.common.occurredAt.toISOString(), 0n],
    ]);
    assert.equal((await recordCustomerWorkspaceTreasury(f.db, customer, receipt)).id, posted.id);
    const trial = await listPostedTrialBalance(f.db, { bookId: f.book.id, fiscalYearId: f.year.id });
    assert.equal(trial.find(row => row.accountId === f.checks.id)?.debitRials.toString(), '500');
    assert.equal(trial.find(row => row.accountId === f.advance.id)?.creditRials.toString(), '500');
    await recordCustomerWorkspaceTreasury(f.db, customer, { ...f.common, kind: 'ALLOCATION', amountRials: 0n,
      receiptId: posted.id, allocations: [{ openItemId: account.openItems[0].id, amountRials: 300n }], idempotencyKey: randomUUID() });
    assert.equal((await read()).debitOpenRials, 400n);
    const occurredAt = new Date('2026-10-02T13:14:15.265Z');
    const otherCustomer = await f.customer();
    const otherProfile = await recordCustomerAccountOperation(f.db, otherCustomer, { ...f.common, kind: 'DEBIT', amountRials: 1n, idempotencyKey: randomUUID() });
    const existing = (profileId: string, serialNumber: string) => createReceivableCheckPrisma(f.db, {
      profileId, legalEntityId: f.book.legalEntityId, serialNumber, bankName: 'بانک خزانه',
      amountRials: 150n, dueAt: new Date('2026-12-17'), occurredAt, actor: f.actor, evidence: { serialNumber },
    });
    const existingCheck = await existing(account.profile!.id, '879123');
    const otherCheck = await existing(otherProfile.profileId, '879124');
    const progressed = await existing(account.profile!.id, '879125');
    const historicalFinancial = await f.db.accountingFinancialAccount.create({ data: {
      legalEntityId: f.book.legalEntityId, kind: 'OTHER', currency: 'IRR', titlePersian: 'حساب تاریخی آزمون',
      activeFrom: f.common.occurredAt, activeTo: new Date('2026-10-03'), createdBy: f.actor.id,
    } });
    const context = await readCustomerWorkspaceContext(f.db, customer);
    assert.ok(context.chequeFinancialAccounts.some(row => row.id === historicalFinancial.id));
    assert.ok(!context.financialAccounts.some(row => row.id === historicalFinancial.id));
    await f.db.accountingCheckInstrumentEvent.create({ data: { checkInstrumentId: progressed.id, sequence: 2, occurredAt,
      eventType: 'RECIPIENT_RETURNED', actorId: f.actor.id, evidenceHash: 'fixture', evidence: {} } });
    assert.deepEqual((await read()).chequeReceiptCandidates.map(row => row.id), [existingCheck.id]);
    const attach = { ...receipt, idempotencyKey: randomUUID(), occurredAt, amountRials: 0n, financialAccountId: historicalFinancial.id,
      cheque: { assetLedgerId: f.checks.id, existingCheckId: existingCheck.id } };
    for (const invalidId of [otherCheck.id, progressed.id, account.treasuryChecks[0].id]) {
      await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...attach, cheque: { ...attach.cheque, existingCheckId: invalidId } }),
        { code: 'RECEIPT_CHECK_INVALID' });
    }
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...attach, amountRials: 1n }), { code: 'RECEIPT_CHECK_INVALID' });
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...attach, actor: { ...f.actor, profile: 'VIEWER' } }),
      { code: 'ACCOUNTING_WRITE_FORBIDDEN' });
    const competingAttach = { ...attach, idempotencyKey: randomUUID() };
    const attempts = await Promise.allSettled([
      recordCustomerWorkspaceTreasury(f.db, customer, attach), recordCustomerWorkspaceTreasury(f.db, customer, competingAttach),
    ]);
    const [accepted] = attempts.flatMap((result, index) => result.status === 'fulfilled' ? [{ result: result.value, index }] : []);
    assert.ok(accepted);
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    const declined = attempts.find(result => result.status === 'rejected');
    assert.equal(declined?.reason?.code, 'RECEIPT_CHECK_INVALID');
    const attached = accepted.result;
    assert.equal((await recordCustomerWorkspaceTreasury(f.db, customer, accepted.index === 0 ? attach : competingAttach)).id, attached.id);
    assert.deepEqual((await read()).receipts.filter(row => row.id === attached.id).map(row => [row.checkInstrumentId, row.amountRials.toString()]), [[existingCheck.id, '150']]);
    const sameDayAllocation = { ...f.common, kind: 'ALLOCATION' as const, amountRials: 0n, receiptId: attached.id,
      occurredAt: new Date('2026-10-02'), allocations: [{ openItemId: account.openItems[0].id, amountRials: 1n }], idempotencyKey: randomUUID() };
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...sameDayAllocation, occurredAt: new Date('2026-10-01') }),
      { code: 'SETTLEMENT_SOURCE_INVALID' });
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...sameDayAllocation, occurredAt: new Date('2026-10-02T03:00:00Z') }),
      { code: 'SETTLEMENT_SOURCE_INVALID' });
    const sameDayApplied = await recordCustomerWorkspaceTreasury(f.db, customer, sameDayAllocation);
    assert.equal((await recordCustomerWorkspaceTreasury(f.db, customer, sameDayAllocation)).id, sameDayApplied.id);
    const sameDayCollection = { ...f.common, kind: 'CHECK_SETTLE' as const, allocations: [], occurredAt: sameDayAllocation.occurredAt,
      amountRials: 150n, expectedSequence: 1, receiptId: attached.id, financialAccountId: f.financial.id,
      bankLedgerId: f.bank.id, idempotencyKey: randomUUID() };
    const collected = await recordCustomerWorkspaceTreasury(f.db, customer, sameDayCollection);
    assert.equal((await recordCustomerWorkspaceTreasury(f.db, customer, sameDayCollection)).id, collected.id);
    assert.equal((await f.db.accountingCheckInstrumentEvent.findUniqueOrThrow({ where: { id: collected.id } })).occurredAt.getTime(), occurredAt.getTime());
    const bank = await recordCustomerWorkspaceTreasury(f.db, customer, { ...f.common, kind: 'RECEIPT', allocations: [],
      amountRials: 25n, bankLedgerId: f.bank.id, financialAccountId: f.financial.id, idempotencyKey: randomUUID() });
    assert.equal((await read()).receipts.find(row => row.id === bank.id)?.refundableRials, 25n);
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...f.common, kind: 'ALLOCATION', amountRials: 0n,
      allocations: [], sourceAllocations: [{ receiptId: attached.id, allocations: [{ openItemId: account.openItems[0].id, amountRials: 1n }] }],
      idempotencyKey: randomUUID() }), { code: 'CUSTOMER_SOURCE_SHARES_CLOSED' });
    const collect = { ...f.common, kind: 'CHECK_SETTLE' as const, allocations: [], occurredAt: new Date('2026-10-03'),
      amountRials: 500n, expectedSequence: 1, receiptId: posted.id, financialAccountId: f.financial.id,
      bankLedgerId: f.bank.id, idempotencyKey: randomUUID() };
    receiptAdmitted = false;
    await recordCustomerWorkspaceTreasury(f.db, customer, collect);
    const afterCollection = await read();
    assert.equal(afterCollection.receipts.length, 3);
    assert.equal(afterCollection.treasuryChecks.find(row => row.id === account.treasuryChecks[0].id)?.status, 'CLEARED');
    assert.equal(afterCollection.receipts.find(row => row.id === posted.id)?.refundableRials, 200n);
    receiptAdmitted = true;
    for (const [instrument, historicalSayad, canonicalSayad] of [
      [otherCheck, ' ۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶ ', '1234567890123456'],
      [progressed, '٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧', '2345678901234567'],
    ] as const) {
      // Reproduce values written before Treasury canonicalized Sayad IDs.
      await f.db.accountingCheckInstrument.update({ where: { id: instrument.id }, data: { sayadId: historicalSayad } });
      await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, {
        ...receipt, idempotencyKey: randomUUID(), cheque: { ...receipt.cheque, serialNumber: canonicalSayad, sayadId: canonicalSayad },
      }), { code: 'CHECK_ALREADY_EXISTS' });
      assert.equal((await f.db.accountingCheckInstrument.findUniqueOrThrow({ where: { id: instrument.id } })).sayadId, historicalSayad);
    }
    const historicalCheque = { ...receipt, idempotencyKey: randomUUID(), cheque: { ...receipt.cheque, serialNumber: '789654', sayadId: undefined } };
    await recordCustomerWorkspaceTreasury(f.db, customer, historicalCheque);
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, customer, { ...historicalCheque, idempotencyKey: randomUUID(),
      cheque: { ...historicalCheque.cheque, serialNumber: ' ۷۸۹۶۵۴ ', bankName: '  بانک  آزمون  ' } }), { code: 'CHECK_ALREADY_EXISTS' });
  } finally { entry.exports = original; await f.close(); }
});
