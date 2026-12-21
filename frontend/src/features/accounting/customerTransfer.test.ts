import test from 'node:test';
import assert from 'node:assert/strict';
import { transferPreview } from './customerTransfer';

test('transfer confirmation preserves the last rial and rejects restricted value', () => {
  assert.deepEqual(transferPreview('۱۲۳٫۴', '1235'), { amount: '1234', remaining: '1' });
  assert.equal(transferPreview('۱۲۳٫۴', '1233'), null);
  assert.equal(transferPreview('۰', '9000'), null);
});
