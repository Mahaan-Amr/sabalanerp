import assert from 'node:assert/strict';
import test from 'node:test';
import { equalPostedLot } from '../projectReturnExchange';
import { matchRedelivery } from '../projectReturnRedelivery';

test('new sale matches reopened quantities once at original all-in price or a documented agreement', () => {
  const returns = [{ evidenceId: 'return', quantity: '2', originalRials: '2468', originalQuantity: '2', agreement: null }];
  const sale = { quantity: '1.5', netRials: '1851' };
  const links = matchRedelivery(returns, sale);
  assert.deepEqual(links, [{ evidenceId: 'return', quantity: '1.5', agreement: null }]);
  assert.throws(() => matchRedelivery(returns, { ...sale, netRials: '1852' }));
  const agreement = { reference: 'signed-564', rateRials: '1300' };
  const altered = [{ ...returns[0], agreement }];
  assert.deepEqual(matchRedelivery(altered, { quantity: '3', netRials: '3900' }),
    [{ evidenceId: 'return', quantity: '2', agreement }]);
  assert.throws(() => matchRedelivery(altered, sale));
});

test('a different replacement uses only the full independently priced lot for the same debtor', () => {
  const sold = { itemId: 'other', quantity: '3.25', amountRials: '1234', party: 'customer' };
  const expected = { itemId: 'other', quantity: '3.25', amountRials: '1234', party: 'customer' };
  assert.ok(equalPostedLot([sold], expected));
  assert.ok(!equalPostedLot([{ ...sold, party: 'partner' }], expected));
  assert.ok(!equalPostedLot([{ ...sold, amountRials: '1235' }], expected));
  assert.ok(!equalPostedLot([{ ...sold, quantity: '3.2' }], expected));
});
