import test from 'node:test';
import assert from 'node:assert/strict';
import { reservationDraft, reservationCommand } from './TripReservation';

test('a refreshed trip preserves cheque priority, exact Persian rials and zero cancellation', () => {
  const sources = [{ originId: 'cash', currentRials: '34' }, { originId: 'check', currentRials: '1200' }];
  const draft = reservationDraft([{ contractId:'A', order:['cash','check'], amountRials:'1500' }],
    sources, [{ contractId:'A', order:['check','removed','cash'], amountRials:'1234' }]);
  assert.equal(draft[0].amountText, '۱٬۲۳۴');
  assert.deepEqual(reservationCommand(draft), [{ contractId:'A', amountRials:'1234', order:['check','cash'] }]);
  assert.equal(reservationCommand([{...draft[0], amountText:'۰'}])[0].amountRials,'0');
  assert.equal(reservationCommand([{...draft[0], amountText:'۲٬۰۰۰٬۰۰۰'}])[0].amountRials,'2000000');
  assert.throws(() => reservationCommand([{...draft[0], amountText:'۱۲٫۳۴'}]));
});
