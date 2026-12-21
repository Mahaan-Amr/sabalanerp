import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { customerFinanceFixture } from './customerFinanceFixture';
import { recordCustomerWorkspaceTreasury, readCustomerWorkspace, recordCustomerAccountOperation } from '../accountingCustomerWorkspace';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('free credit transfer requires an explicit manager decision', async () => {
  const input = { kind: 'TRANSFER', actor: { id: 'accountant', profile: 'ACCOUNTANT' } } as Parameters<typeof recordCustomerAccountOperation>[2];
  await assert.rejects(recordCustomerAccountOperation(null!, 'customer:a', input), { code: 'TRANSFER_MANAGER_REQUIRED' });
});

test('transfer spends free value once, preserves linked histories and competes with refund', { skip: !url, timeout: 360000 }, async () => {
  const f = await customerFinanceFixture(url!);
  try {
    const source = await f.customer(), destinationId = await f.customer();
    const bank = { financialAccountId: f.financial.id, bankLedgerId: f.bank.id };
    const receipt = await recordCustomerWorkspaceTreasury(f.db, source, { ...f.common, ...bank, kind: 'RECEIPT',
      amountRials: 1235n, allocations: [], idempotencyKey: randomUUID() });
    const input = { ...f.common, actor: { ...f.actor, profile: 'ACCOUNTING_MANAGER' as const }, kind: 'TRANSFER' as const,
      customerRequest: 'نامه مشتری شماره ۷', managerApproved: true, destinationId, receiptId: receipt.id, amountRials: 1234n, idempotencyKey: randomUUID() };
    const post = (changes: Partial<typeof input> = {}) => recordCustomerAccountOperation(f.db, source, { ...input, ...changes });
    await assert.rejects(post({ customerRequest: '' }), { code: 'TRANSFER_REQUEST_REQUIRED' });
    await assert.rejects(post({ reference: '' }), { code: 'ACCOUNTING_EVIDENCE_REQUIRED' });
    await assert.rejects(post({ managerApproved: false }), { code: 'TRANSFER_MANAGER_REQUIRED' });
    await assert.rejects(post({ destinationId: source }), { code: 'TRANSFER_CUSTOMER_INVALID' });
    await assert.rejects(post({ amountRials: 1236n }), { code: 'TRANSFER_INSUFFICIENT' });
    const [result, retry] = await Promise.all([post(), post()]);
    assert.deepEqual(result, retry);
    await assert.rejects(post({ amountRials: 1n }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    const read = async (id: string) => readCustomerWorkspace(f.db, { id, userId: f.actor.id,
      asOf: new Date(Math.max(Date.now(), (await f.db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0].at.getTime())) });
    const from = await read(source), to = await read(destinationId);
    assert.equal(from.netBalanceRials, -1n);
    assert.deepEqual(from.reconciliation?.issues, []);
    assert.deepEqual(to.reconciliation?.issues, []);
    assert.equal(from.receipts[0].freeRials, 1n);
    assert.equal(to.receipts.length, 0);
    assert.equal(to.netBalanceRials, -1234n);
    assert.equal(to.openItems[0].freeRials, 1234n);
    assert.deepEqual(from.movements.filter(row => row.voucherId === result.voucherId).map(row => row.debit), ['1234']);
    assert.equal(to.movements[0].voucherId, result.voucherId);
    await assert.rejects(recordCustomerWorkspaceTreasury(f.db, source, { ...f.common, actor: input.actor,
      kind: 'REVERSE_ALLOCATION', amountRials: 0n, allocationId: from.receipts[0].allocations[0].id,
      allocations: [], idempotencyKey: randomUUID() }), { code: 'TRANSFER_REVERSAL_FORBIDDEN' });
    const race = await Promise.allSettled([post({ amountRials: 1n, idempotencyKey: randomUUID() }),
      recordCustomerAccountOperation(f.db, source, { ...f.common, ...bank, kind: 'REFUND', amountRials: 1n, receiptId: receipt.id, idempotencyKey: randomUUID() })]);
    assert.equal(race.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal((await read(source)).netBalanceRials, 0n);
    const back = await recordCustomerAccountOperation(f.db, destinationId, { ...input, destinationId: source, receiptId: undefined,
      creditItemId: to.openItems[0].id, idempotencyKey: randomUUID() });
    const after = await read(source);
    assert.equal(after.netBalanceRials, -1234n);
    assert.ok(after.movements.some(row => row.voucherId === back.voucherId && row.credit === '1234'));
    assert.deepEqual(after.reconciliation?.issues, []);
    const cheque = await recordCustomerWorkspaceTreasury(f.db, source, { ...f.common, kind: 'RECEIPT',
      amountRials: 500n, allocations: [], financialAccountId: f.financial.id, idempotencyKey: randomUUID(),
      cheque: { assetLedgerId: f.checks.id, serialNumber: '341221', bankName: 'بانک آزمون', sayadId: '0123456789012345', dueAt: new Date('2027-01-03') } });
    await assert.rejects(post({ receiptId: cheque.id, amountRials: 1n, idempotencyKey: randomUUID() }), { code: 'CHECK_NOT_REFUNDABLE' });
  } finally { await f.close(); }
});
