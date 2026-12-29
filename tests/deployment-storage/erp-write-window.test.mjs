import test from 'node:test';
import assert from 'node:assert/strict';
import {compareWindow} from '../../deploy/scripts/erp-write-window.mjs';
const a='a'.repeat(64),b='b'.repeat(64);
const sample={format:'sabalan-write-window/v1',productionAdmission:false,database:a,arm:b,
  since:111000,until:120000,observed:120900,attendance:{count:1,digest:a},events:{count:0,digest:null}};
const returned={...sample,arm:a,observed:143000};
const green={arm:b,observedAt:110},back={arm:a,observedAt:140};
test('preserve buyer code creation, attempts, provider acceptance and recovery on older receipts',()=>{
  const empty={count:0,digest:null}, row={count:1,digest:a};
  const keys=['buyerCodes','buyerAttempts','buyerSent','buyerRecoveries','smsIntents','smsAttempts','smsSent','smsUnknown'];
  const first={...sample,format:'sabalan-write-window/v3',attendance:empty,deliveries:empty,
    paper:empty,notices:empty,attempts:empty,...Object.fromEntries(keys.map(k=>[k,empty]))};
  const second={...first,arm:a,observed:143000};
  assert.throws(()=>compareWindow(green,back,first,second),/ERP_EMPTY_WINDOW/);
  for(const key of keys){
    const before={...first,[key]:row}, after={...second,[key]:row};
    assert.equal(compareWindow(green,back,before,after),1);
    for (const change of [empty,{...row,digest:b},undefined])
      assert.throws(()=>compareWindow(green,back,before,{...after,[key]:change}));
    assert.throws(()=>compareWindow(green,back,before,{...after,format:'sabalan-write-window/v2'}));
    assert.throws(()=>compareWindow(green,back,{...before,paper:undefined},{...after,paper:undefined}));
  }
});
test('compare the exact frozen set after return, ignoring later additions outside the window',()=>{
  assert.equal(compareWindow(green,back,sample,returned),1);
});
test('refuse empty, changed, differently timed or unbound reads',()=>{
  for (const delta of [{database:b},{arm:b},{since:112000},{until:119000},{observed:139000},
    {attendance:{count:1,digest:b}},{events:{count:1,digest:b}},{productionAdmission:true}])
    assert.throws(()=>compareWindow(green,back,sample,{...returned,...delta}));
  for (const delta of [{attendance:sample.events},{attendance:{count:-1,digest:a}},
    {events:{count:0,digest:b}},{since:109000},{until:141000},{observed:1210000}]){
    assert.throws(()=>compareWindow(green,back,{...sample,...delta},{...returned,...delta,observed:143000}));
  }
});

test('558 compares paper confirmations and message attempts, including those on older records',()=>{
  const empty={count:0,digest:null}, row={count:1,digest:a};
  const frozen={...sample,format:'sabalan-write-window/v2',attendance:empty,deliveries:empty,
    paper:row,notices:empty,attempts:row};
  const later={...frozen,arm:a,observed:143000};
  assert.equal(compareWindow(green,back,frozen,later),2);
  for (const key of ['deliveries','paper','notices','attempts']){
    assert.throws(()=>compareWindow(green,back,frozen,{...later,[key]:{count:1,digest:b}}));
    assert.throws(()=>compareWindow(green,back,{...frozen,[key]:undefined},{...later,[key]:undefined}));
  }
  assert.throws(()=>compareWindow(green,back,frozen,returned));
  assert.throws(()=>compareWindow(green,back,{...frozen,paper:empty,attempts:empty},
    {...later,paper:empty,attempts:empty}));
});
