import test from 'node:test';
import assert from 'node:assert/strict';
import { reservationDraft, reservationCommand } from './TripReservation';

test('a refreshed trip preserves cheque priority, exact Persian tomans and zero cancellation', () => {
  const sources = [{ originId: 'cash', currentRials: '34' }, { originId: 'check', currentRials: '1200' }];
  const draft = reservationDraft([{ contractId:'A', order:['cash','check'], amountRials:'1500' }],
    sources, [{ contractId:'A', order:['check','removed','cash'], amountRials:'1234' }]);
  assert.equal(draft[0].amountTomans, '۱۲۳٫۴');
  assert.deepEqual(reservationCommand(draft), [{ contractId:'A', amountRials:'1234', order:['check','cash'] }]);
  assert.equal(reservationCommand([{...draft[0], amountTomans:'۰'}])[0].amountRials,'0');
  assert.throws(() => reservationCommand([{...draft[0], amountTomans:'۱۲٫۳۴'}]));
});
