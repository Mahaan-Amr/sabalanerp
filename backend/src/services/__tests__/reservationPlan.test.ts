import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReservations } from '../salesDispatchInvoice/reservationPlan';

const portions = [
  {contractId:'A', amountRials:1234n, contractNumber:'1'},
  {contractId:'B', amountRials:300n, contractNumber:'2'},
];
const sources = [
  {originId:'check', contractId:'A', availableRials:1000n, check:true},
  {originId:'cash', contractId:'A', availableRials:900n, check:false},
  {originId:'other', contractId:'B', availableRials:100n, check:false},
];
test('trip preview reserves only each contract’s own advance, money before cheques', () => {
  assert.deepEqual(planReservations(portions, sources), [
    {contractId:'A', amountRials:'1234', order:['cash','check'], shares:['900','334']},
    {contractId:'B', amountRials:'100', order:['other'], shares:['100']},
  ]);
});
test('accountant can cap the first contract, prefer its cheque and cancel the second', () => {
  const change = [
    {contractId:'A', amountRials:'1101', order:['check','cash']},
    {contractId:'B', amountRials:'0', order:['other']},
  ];
  assert.deepEqual(planReservations(portions,sources,change).map(p=>p.shares), [['1000','101'],['0']]);
  for (const invalid of [{amountRials:'1235'},{amountRials:'1.2'},{order:['other','cash']},{order:['cash','cash']}]) {
    assert.throws(()=> planReservations(portions,sources,[{...change[0],...invalid},change[1]]));
  }
});
