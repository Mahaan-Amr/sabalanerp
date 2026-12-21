import assert from 'node:assert/strict';
import test from 'node:test';
import { reversalPermissionBlocker, chequeNonpaymentPreview, eligibleCheckReceipt, cancellationBlocker, cancellationPreview, operationBlocker, relatedReceiptDocuments } from './customerReceiptCancellation';

const receipt = { id: 'r', postedVoucherId: 'original', occurredAt: '2026-10-01', amountRials: '500000000',
  refundedRials: '0', allocatedRials: '0', allocations: [] };
test('cancellation never inherits grouped or other write availability', () => {
  assert.ok(operationBlocker('CANCEL_RECEIPT', { sourceShareWrites: { status: 'AVAILABLE' } }));
  assert.ok(operationBlocker('CHECK_SETTLE', { receiptCancellation: { status: 'AVAILABLE' } }));
  assert.equal(operationBlocker('CANCEL_RECEIPT', { receiptCancellation: { status: 'AVAILABLE' } }), undefined);
  assert.equal(operationBlocker('RECEIPT', {}), undefined);
  assert.ok(operationBlocker('REVERSE_REFUND', {}));
  assert.equal(operationBlocker('REVERSE_REFUND', { sourceShareWrites: { status: 'AVAILABLE' } }), undefined);
});
test('only managers cancel receipts or reverse consumed amounts, including a one-rial correction', () => {
  for (const kind of ['CANCEL_RECEIPT', 'REVERSE_ALLOCATION', 'CORRECT_RECEIPT', 'RESOLVE_RECEIPT'] as const) {
    assert.match(reversalPermissionBlocker(kind, false, '1') ?? '', /مدیر حسابداری/);
    assert.equal(reversalPermissionBlocker(kind, true, '1'), undefined);
  }
  assert.equal(reversalPermissionBlocker('CORRECT_RECEIPT', false, '0'), undefined);
  assert.equal(reversalPermissionBlocker('CHECK_SETTLE', false, '1'), undefined);
});
test('preview removes only this credit and includes just the active debts', () => {
  assert.deepEqual(cancellationPreview(receipt, '-499720000'), { netAfter: '280000', reversals: [] });
  const lines = [{ openItemId: 'debt', amountRials: '200000' }];
  const active = { id: 'a', createdAt: '2026-10-02', ledgerVoucherId: 'v', reversedAt: null, lines };
  const reviewed = { ...receipt, allocatedRials: '200000', allocations: [active, { ...active, id: 'old', reversedAt: '2026-10-02' }] };
  assert.deepEqual(cancellationPreview(reviewed, '-499720000').reversals, [{ allocationId: 'a', lines }]);
  assert.equal(cancellationBlocker(receipt, []), undefined);
  assert.ok(cancellationBlocker({ ...receipt, refundedRials: '1' }, []));
  assert.ok(cancellationBlocker({ ...receipt, componentKind: 'CHECK' }, []));
  assert.ok(cancellationBlocker({ ...receipt, effectiveAmountRials: '0' }, []));
});
test('original and cancellation documents link both ways without including corrections', () => {
  const row = { id: 'adj', kind: 'CANCEL_RECEIPT', ledgerVoucherId: 'offset', deltaRials: '-500000000', reason: 'test', reference: 'test', occurredAt: '2026-10-02' };
  const receipts = [{ ...receipt, adjustments: [row, { ...row, kind: 'CORRECT_RECEIPT', ledgerVoucherId: 'other' }] }];
  assert.deepEqual(relatedReceiptDocuments(receipts, 'original').map(link => link.id), ['offset']);
  assert.deepEqual(relatedReceiptDocuments(receipts, 'offset').map(link => link.id), ['original']);
  assert.deepEqual(relatedReceiptDocuments(receipts, 'other'), []);
});

test('cheque nonpayment previews a distinct obligation and keeps the invoice settled', () => {
  const check = { ...receipt, amountRials: '5000', allocatedRials: '2000', freeRials: '1000', reservedRials: '2000' };
  assert.deepEqual(chequeNonpaymentPreview(check, BigInt(2500)), { free: '1000', designated: '0', reserved: '1500', overdue: '0' });
  assert.deepEqual(chequeNonpaymentPreview(check, BigInt(5000)), { free: '1000', designated: '0', reserved: '2000', overdue: '2000' });
});
test('custody, bank results and recipient returns require different cheque states', () => {
  const linked = { ...receipt, componentKind: 'CHECK', checkInstrumentId: 'c' };
  const check = { id: 'c', status: 'RECEIVED', serialNumber: '1', bankName: 'bank', amountRials: receipt.amountRials,
    direction: 'RECEIVABLE', dueAt: receipt.occurredAt, events: [{ sequence: 1 }] };
  assert.ok(eligibleCheckReceipt('CHECK_ENDORSE', linked, [check]));
  assert.equal(eligibleCheckReceipt('CHECK_ENDORSE', linked, [{ ...check, clearedRials: '1' }]), false);
  assert.ok(eligibleCheckReceipt('CHECK_RECIPIENT_RETURN', linked, [{ ...check, status: 'ENDORSED' }]));
  assert.equal(eligibleCheckReceipt('CHECK_SETTLE', linked, [{ ...check, status: 'ENDORSED' }]), false);
  assert.ok(eligibleCheckReceipt('CHECK_SETTLE', linked, [{ ...check, status: 'DEPOSITED' }]));
  assert.equal(eligibleCheckReceipt('CHECK_DEPOSIT', linked, [{ ...check, status: 'DEPOSITED' }]), false);
});
