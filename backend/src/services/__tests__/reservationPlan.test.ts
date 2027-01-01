import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planExitReservations, planReservations } from '../salesDispatchInvoice/reservationPlan';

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

test('exit adds only advances designated between issue and exit without displacing existing reservations or manual caps', () => {
  const trip = { issuedAt: new Date(100), exitedAt: new Date(300), manual: false };
  const advances = [
    { ...sources[0], currentRials: '900', createdAt: new Date(50), occurredAt: new Date(50) },
    { ...sources[1], currentRials: '0', createdAt: new Date(200), occurredAt: new Date(150) },
    { ...sources[2], currentRials: '0', createdAt: new Date(301), occurredAt: new Date(200) },
    { ...sources[2], originId: 'future', currentRials: '0', createdAt: new Date(250), occurredAt: new Date(301) },
  ];
  assert.deepEqual(planExitReservations(portions, advances, trip), [
    { contractId: 'A', amountRials: '1234', order: ['cash','check'], shares: ['334','900'] },
    { contractId: 'B', amountRials: '0', order: [], shares: [] },
  ]);
  assert.equal(planExitReservations(portions, advances, { ...trip, manual: true }), undefined);
  assert.equal(planExitReservations(portions, advances.slice(0,1), trip), undefined);
  assert.deepEqual(planExitReservations(portions, advances.slice(1), trip), [
    { contractId: 'A', amountRials: '900', order: ['cash'], shares: ['900'] },
    { contractId: 'B', amountRials: '0', order: [], shares: [] },
  ]);
});

test('exit catches an earlier unreserved designation omitted at issue without reusing prior holds', () => {
  const trip = { issuedAt:new Date(100), exitedAt:new Date(300), manual:false };
  const source = { originId:'advance', contractId:'A', availableRials:2000000n, check:false,
    currentRials:'0', createdAt:new Date(50), occurredAt:new Date(40), missedAtIssue:true };
  const portion = [{ contractId:'A', contractNumber:'1', amountRials:3000000n }];
  assert.deepEqual(planExitReservations(portion,[source],trip), [
    { contractId:'A', amountRials:'2000000', order:['advance'], shares:['2000000'] },
  ]);
  assert.equal(planExitReservations(portion,[source],{...trip,manual:true}),undefined);
  assert.equal(planExitReservations(portion,[{...source,missedAtIssue:false}],trip),undefined);
  assert.equal(planExitReservations(portion,[{...source,contractId:'B'}],trip),undefined);
  assert.equal(planExitReservations(portion,[{...source,occurredAt:new Date(301)}],trip),undefined);
});
