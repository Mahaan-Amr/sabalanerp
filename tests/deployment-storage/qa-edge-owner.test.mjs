import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedOwner} from '../../deploy/scripts/qa-edge-owner.mjs';

const rows=Array.from({length:6},(_,i)=>({
  id:'stage-'+i,owner:'synthetic-maintenance',closed:true,verified:true,
  phase:i===5?'SYNTHETIC_RUNTIME_VERIFIED':'SYNTHETIC_MIGRATIONS_VERIFIED',
}));
const ids=rows.map(r=>r.id);
test('only the exact six completed synthetic operations identify the QA owner',()=>{
  assert.equal(verifiedOwner(rows,ids),'synthetic-maintenance');
  for(const key of ['owner','closed','verified','phase','id']) {
    const changed=structuredClone(rows);
    changed[3][key]=key==='owner'?'other':null;
    assert.throws(()=>verifiedOwner(changed,ids));
  }
  for(const changed of [rows.slice(1),[...rows,rows[0]],rows.toReversed()]) {
    assert.throws(()=>verifiedOwner(changed,ids));
  }
  assert.throws(()=>verifiedOwner(rows,ids.slice(0,5)));
});
