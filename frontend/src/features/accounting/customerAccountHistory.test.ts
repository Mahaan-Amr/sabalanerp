import assert from 'node:assert/strict';
import test from 'node:test';
import { customerAccountHistory } from './customerAccountHistory';
import type { CustomerAccount } from './customerAccountModel';

test('history merges posting times, non-ledger events and cheque stages without duplicate sales', () => {
  const at = '2026-10-01';
  const event = {sequence:1, eventType:'DEPOSITED', occurredAt:at, createdAt:at};
  const rows = customerAccountHistory({
    contracts:[], payments:[], receivables:[], financialRecords:[],
    movements:[{id:'m',label:'فروش',at,recordedAt:'2026-11-02',debit:'120',credit:'0',voucherId:'v'}],
    exitedSales:[{id:'m',voucherId:'v',at},{id:'r',voucherId:'other',at,amountRials:'-80',label:'برگشت'}],
    advanceMovements:[{id:'a',kind:'RESERVE',occurredAt:at,createdAt:'2026-11-01',deltaRials:'0',reservedDeltaRials:'200'}],
    treasuryChecks:[{id:'check',serialNumber:'123',history:[event]}],
    openingChequeHistory:[{id:'check',basis:{},events:[event]}],
    collections:[{id:'c',createdAt:'2026-10-02',note:'تماس'}],
  } as unknown as CustomerAccount);
  assert.deepEqual(rows.map(row=>row.id), ['entry:m','advance:a','collection:c','sale:r','check:check:1']);
  assert.equal(rows[1].amount,'۲۰ تومان');
  assert.match(rows[4].title,/واگذارشده/);
});
