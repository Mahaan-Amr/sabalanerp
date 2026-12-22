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
    openItems:[{id:'due',kind:'RECEIVABLE',invoiceId:'sale',remainingRials:'6000',originalRials:'9000'},
      {id:'debt',kind:'RECEIVABLE',sourceKind:'DEBIT',remainingRials:'3000'},
      {id:'paid',kind:'RECEIVABLE',invoiceId:'settled',remainingRials:'0'}, {id:'x',kind:'CREDIT',freeRials:'1000',refundableRials:'0'}],
  } as unknown as CustomerAccount;
  const cards = customerOverview(account);
  assert.deepEqual(cards.map(row => row.value),
    ['280000000','9007199254740799','110000000','6000','9997000'].map(rialText));
  assert.deepEqual(cards[3].rows.map(row => row.id), ['due']);
  assert.deepEqual(cards[4].rows.map(row => row.id), ['bank']);
  const unknown = customerOverview({...account,measures:[],exitedSales:undefined});
  assert.equal(unknown[1].value, 'نیازمند بررسی');
  assert.equal(unknown[2].value, 'نیازمند بررسی');
});
