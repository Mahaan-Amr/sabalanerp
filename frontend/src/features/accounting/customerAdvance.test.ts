import assert from 'node:assert/strict';
import test from 'node:test';
import { allocationBalances, redirectPlan, customerAllocationData, customerAllocationPlan } from './customerAllocationPlan';
import { freeReceiptOffer } from './customerAssigned';
import { recoveredAllocationDraft } from './customerAllocationPending';
import type { CustomerAccount } from './customerAccountModel';

test('5000 rial across two free sources against 3000 awaiting exit warns without capping', () => {
  const data = customerAllocationData({
    contracts: [{ id: 'c', contractNumber: '1', advance: { awaitingExitRials: '3000', designatedRials: '0', version: 'v' } }],
    receipts: [], treasuryChecks: [],
    openItems: ['a','b'].map(id => ({ id, kind: 'CREDIT', remainingRials: '4000', freeRials: '3000' })),
  } as unknown as CustomerAccount);
  const plan = customerAllocationPlan(data, { selected: ['advance:c'], enabled: ['credit:a','credit:b'],
    amounts: { 'advance:c': '5000' }, budgets: { 'credit:a': '2001' } });
  assert.equal(plan.valid, true);
  assert.deepEqual(plan.designations.map(row => row.amountRials), ['2001','2999']);
  assert.equal(plan.excess['advance:c'], BigInt(2000));
  assert.deepEqual(plan.sourceAllocations, []);
});

test('one 5000 rial plan covers advance, invoice and prior obligation with editable source shares', () => {
  const data = customerAllocationData({
    contracts: [{ id: 'c', contractNumber: '1', advance: { awaitingExitRials: '3000', designatedRials: '0', version: 'v' } }],
    receipts: [], treasuryChecks: [],
    openItems: [
      { id: 'a', kind: 'CREDIT', remainingRials: '3000' }, { id: 'b', kind: 'CREDIT', remainingRials: '2000' },
      { id: 'i', kind: 'RECEIVABLE', sourceKind: 'SALE', contractId: 'c', invoiceNumber: '123', originalRials: '1500', remainingRials: '1500' },
      { id: 'o', kind: 'RECEIVABLE', sourceKind: 'OPENING', description: 'تعهد قبلی', originalRials: '3000', remainingRials: '3000' },
    ],
  } as unknown as CustomerAccount);
  assert.equal(data.groups.find(group => group.id === 'standalone')?.label, 'تعهدات مالی قبلی');
  const plan = customerAllocationPlan(data, { selected: ['advance:c','i','o'], enabled: ['credit:a','credit:b'],
    amounts: { 'advance:c': '۲۰۰۰', i: '۱۵۰۰', o: '۱۰۰۰', 'share:i:credit:a': '۱٬۲۳۴' }, budgets: {} });
  assert.equal(plan.valid, true);
  assert.equal(plan.capacity - plan.total, BigInt(500));
  assert.equal(plan.sourceAllocations[0].allocations[0].amountRials, '1234');
  assert.equal(plan.sourceAllocations[1].allocations[0].amountRials, '266');
  assert.equal(plan.selectedDebts.find(row => row.item.id === 'o')!.remaining, BigInt(3000));
});

test('redirecting an advance accepts Persian rials and excludes the reserved share', () => {
  const account = { allocationVersion: 'snapshot', advanceMovements: [
    { id: 'm', contractId: 'old', receiptId: 'r', availableRials: '1234' },
  ], contracts: [{ id: 'new', advance: { version: 'v', designatedRials: '50', awaitingExitRials: '1000' } }] } as unknown as CustomerAccount;
  const draft = { originId: 'm', destination: 'new', amount: '۱٬۲۳۴' };
  const transfer = redirectPlan(account, draft)!;
  assert.equal(transfer.designation.amountRials, '1234');
  assert.equal(transfer.excess, BigInt(284));
  assert.equal(redirectPlan(account, { ...draft, amount: '۱٬۲۳۵' }), undefined);
  assert.equal(redirectPlan(account, { ...draft, destination: '' })?.designation.release, true);
});

test('later receipt settles selected trips independently in Persian rials', () => {
  const data = customerAllocationData({
    contracts: [{ id: 'c', contractNumber: '۱' }],
    receipts: [{ id: 'later', componentKind: 'BANK', occurredAt: '2026-12-01', freeRials: '125' }],
    treasuryChecks: [],
    openItems: ['first','second','other'].map(id => ({ id, kind: 'RECEIVABLE', sourceKind: 'SALE',
      contractId: 'c', invoiceNumber: id, originalRials: '100', remainingRials: '100' })),
  } as unknown as CustomerAccount);
  const plan = customerAllocationPlan(data, { selected: ['first','second'], enabled: ['receipt:later'],
    amounts: { first: '۲۴', second: '۱۰۰' }, budgets: {} });
  assert.equal(plan.valid, true);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.sourceAllocations)), [{ receiptId: 'later', allocations: [
    { openItemId: 'first', amountRials: '24' }, { openItemId: 'second', amountRials: '100' },
  ] }]);
  assert.equal(plan.capacity - plan.total, BigInt(1));
});

test('contract coverage subtracts designated funds once, including reservations, and separates excess', () => {
  const data = customerAllocationData({
    contracts: [{ id: 'c', contractNumber: '100888', advance: { awaitingExitRials: '280000000',
      designatedRials: '100000000', reservedRials: '25000000', version: 'v' } }],
    receipts: [], treasuryChecks: [], openItems: [],
  } as unknown as CustomerAccount);
  const contract = data.debts[0];
  const before = BigInt(180000000);
  assert.deepEqual(allocationBalances(contract, BigInt(0)), { before, after: before, excess: BigInt(0) });
  assert.equal(allocationBalances(contract, BigInt(5001)).after, BigInt(179994999));
  assert.deepEqual(allocationBalances(contract, before), { before, after: BigInt(0), excess: BigInt(0) });
  assert.deepEqual(allocationBalances(contract, before + BigInt(1)), { before, after: BigInt(0), excess: BigInt(1) });
  assert.deepEqual(allocationBalances({ ...contract, remaining: BigInt(0) }, BigInt(1)),
    { before: BigInt(0), after: BigInt(0), excess: BigInt(100000001) });
});

test('invoices and previous obligations use open balance without subtracting prior payments twice', () => {
  const debt = { remaining: BigInt(1500), original: BigInt(3000) };
  assert.deepEqual(allocationBalances(debt, BigInt(500)),
    { before: BigInt(1500), after: BigInt(1000), excess: BigInt(0) });
  assert.equal(allocationBalances(debt, BigInt(1501)).after, BigInt(-1));
});

test('pending allocation restores legacy toman amounts, shares and limits once without rewriting the verified draft', () => {
  const draft = { selected: ['sale'], enabled: ['credit:a'], budgets: { 'credit:a': '۹۰۰٬۷۱۹٬۹۲۵٬۴۷۴٬۰۹۹٫۳' },
    amounts: { sale: '۵۰', 'share:sale:credit:a': '0.1' } };
  const recovered = recoveredAllocationDraft({ format: 'sabalan-allocation-pending/v1', draft });
  assert.deepEqual(recovered.amounts, { sale: '500', 'share:sale:credit:a': '1' });
  assert.equal(recovered.budgets['credit:a'], '9007199254740993');
  assert.equal(draft.amounts.sale, '۵۰');
  // Unselected inputs may have been incomplete when a valid request was sent.
  const stale = { ...draft, budgets: { ...draft.budgets, unused: '۱٫' } };
  assert.equal(recoveredAllocationDraft({ format: 'sabalan-allocation-pending/v1', draft: stale }).budgets.unused, '');
  assert.deepEqual(recoveredAllocationDraft({ format: 'sabalan-allocation-pending/v2', draft: recovered }), recovered);
});

test('open invoices offer only usable free receipts and leave destination and amount for the accountant', () => {
  const account = {
    contracts: [], treasuryChecks: [],
    receipts: [
      { id: 'a', componentKind: 'BANK', occurredAt: '2026-12-01', amountRials: '500', freeRials: '80' },
      { id: 'b', componentKind: 'CHECK', occurredAt: '2026-12-01', freeRials: '50' },
    ],
    openItems: [
      { id: 'i', kind: 'RECEIVABLE', sourceKind: 'SALE', invoiceId: 'trip', originalRials: '100', remainingRials: '60' },
      { id: 'c', kind: 'CREDIT', remainingRials: '500' },
    ],
  } as unknown as CustomerAccount;
  const data = customerAllocationData(account);
  const offer = freeReceiptOffer(account, data.sources)!;
  assert.deepEqual(offer, { keys: ['receipt:a'], amount: BigInt(80) });
  const plan = customerAllocationPlan(data, { selected: [], enabled: offer.keys, amounts: {}, budgets: {} });
  assert.equal(plan.valid, false);
  assert.deepEqual(plan.sourceAllocations, []);
  assert.equal(freeReceiptOffer({ ...account, openItems: [] }, data.sources), undefined);
  assert.equal(freeReceiptOffer(account, data.sources.slice(1)), undefined);
});
