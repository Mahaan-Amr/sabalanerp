import assert from 'node:assert/strict';
import test from 'node:test';
import { customerOverview, rialText } from './customerOverview';
import type { CustomerAccount } from './customerAccountModel';

test('overview keeps finalized, net receipts, net dispatched and free advances distinct', () => {
  const active = { id:'a', status:'SIGNED', currentFinal:true, advance:{grossRials:'280000000'} };
  const account = {
    contracts:[active, {...active,status:'EXPIRED'}, {...active,status:'CANCELLED'},
      {...active,isInactive:true}, {...active,currentFinal:false}],
    measures:[{key:'receipts',amountRials:'110005000',rows:[
      {id:'bank',amountRials:'110000000'}, {id:'cheque',amountRials:'5000'}]}],
    receipts:[{id:'bank',freeRials:'9997000',refundableRials:'9000000'}, {id:'cheque',freeRials:'0'}],
    refunds:[{id:'r',amountRials:'5000'}, {id:'void',amountRials:'100',reversalVoucherId:'v'}],
    exitedSales:[{amountRials:'9007199254740999'},{amountRials:'-200'}],
    openItems:[{id:'x',kind:'CREDIT',freeRials:'1000',refundableRials:'0'}],
  } as unknown as CustomerAccount;
  const cards = customerOverview(account, 'جاری');
  assert.deepEqual(cards.slice(0,4).map(row => row.value),
    ['280000000','110000000','9007199254740799','9997000'].map(rialText));
  assert.deepEqual(cards[3].rows.map(row => row.id), ['bank']);
  assert.deepEqual(cards[4].rows.map(row => row.id), ['x']);
  assert.equal(cards[6].value, 'جاری');
  const unknown = customerOverview({...account,measures:[],exitedSales:undefined}, '');
  assert.equal(unknown[1].value, 'نیازمند بررسی');
  assert.equal(unknown[2].value, 'نیازمند بررسی');
});
