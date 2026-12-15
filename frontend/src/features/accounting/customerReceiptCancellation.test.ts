import assert from 'node:assert/strict';
import test from 'node:test';
import { cancellationBlocker, cancellationPreview, operationBlocker, relatedReceiptDocuments } from './customerReceiptCancellation';

const receipt = { id: 'r', postedVoucherId: 'original', occurredAt: '2026-10-01', amountRials: '500000000',
  refundedRials: '0', allocatedRials: '0', allocations: [] };
test('cancellation never inherits grouped or other write availability', () => {
  assert.ok(operationBlocker('CANCEL_RECEIPT', { sourceShareWrites: { status: 'AVAILABLE' } }));
  assert.ok(operationBlocker('CHECK_SETTLE', { receiptCancellation: { status: 'AVAILABLE' } }));
  assert.equal(operationBlocker('CANCEL_RECEIPT', { receiptCancellation: { status: 'AVAILABLE' } }), undefined);
  assert.equal(operationBlocker('RECEIPT', {}), undefined);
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
