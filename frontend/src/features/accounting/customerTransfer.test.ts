import test from 'node:test';
import assert from 'node:assert/strict';
import { transferPreview, outgoingTransfers } from './customerTransfer';

test('only active outgoing transfers can be selected for full reversal', () => {
  const active = { sourceKind: 'TRANSFER_OUT', ledgerVoucherId: 'original', originalRials: '1234' };
  assert.deepEqual(outgoingTransfers([active, { ...active, transferReversed: true }, { ...active, sourceKind: 'TRANSFER_IN' },
    { ...active, sourceKind: 'TRANSFER_OUT_REVERSAL' }]), [active]);
});

test('transfer confirmation preserves the last rial and rejects restricted value', () => {
  assert.deepEqual(transferPreview('۱۲۳٫۴', '1235'), { amount: '1234', remaining: '1' });
  assert.equal(transferPreview('۱۲۳٫۴', '1233'), null);
  assert.equal(transferPreview('۰', '9000'), null);
});
