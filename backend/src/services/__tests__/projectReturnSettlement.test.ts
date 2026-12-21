import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReturnCredit } from '../projectReturnSettlement';

test('final first, residual redelivery designated, exact rials', () => {
  assert.deepEqual(splitReturnCredit(60n,40n,50n), { offset:50n, free:10n, designated:40n });
});
import { priceReturnSplit } from '../projectReturnSettlement';
import { matchReturnQuantity } from '../projectReturnDelivery';
import { returnCreditBacking } from '../customerCheckDishonour';

test('10 returned against 8 evidenced, keep 2 pending without granting another shipment', () => {
  assert.deepEqual(matchReturnQuantity(10n,8n), { matched:8n,pending:2n });
  assert.deepEqual(priceReturnSplit(1234n,'10','4'), { finalQuantity:'6.000',redeliveryRials:'494' });
  assert.throws(() => priceReturnSplit(1234n,'10','10.01'));
  assert.deepEqual(splitReturnCredit(60n,40n,80n), { offset:80n,free:0n,designated:20n });
});

test('return offsets are not cash, collections and replacement cover residual credits only once', () => {
  const credits = [{ id:'r1',referenceInvoiceId:'sale',originalRials:100n,offsetRials:50n,requireBacking:true },
    { id:'r2',referenceInvoiceId:'sale',originalRials:100n,requireBacking:true }];
  const cheque = { checkId:'ch', collected:0n, lines:[{invoiceId:'sale',amountRials:100n}] };
  assert.deepEqual([...returnCreditBacking(credits,[cheque])], [['r1',50n],['r2',0n]]);
  assert.deepEqual([...returnCreditBacking(credits,[{...cheque,collected:25n},
    {checkId:null,collected:30n,lines:[{obligationCheckId:'ch',amountRials:30n}]}])], [['r1',100n],['r2',5n]]);
});
