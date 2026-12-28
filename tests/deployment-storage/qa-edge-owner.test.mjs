import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedOwner,verifiedRestoredOwner} from '../../deploy/scripts/qa-edge-owner.mjs';

const rows=Array.from({length:6},(_,i)=>({
  id:'stage-'+i,owner:'synthetic-maintenance',closed:true,verified:true,
  phase:i===5?'SYNTHETIC_RUNTIME_VERIFIED':'SYNTHETIC_MIGRATIONS_VERIFIED',
}));
const ids=rows.map(r=>r.id);
test('bind a restored QA baseline to one closed rollback and the original six operations',()=>{
  const rollback={id:'deploy-20261228T075426Z-caca19d07bd868e8-release',phase:'ROLLED_BACK',closed:true,owner:'synthetic-maintenance',verified:null};
  const verify=(r,oid='154723')=>verifiedRestoredOwner(r,ids,oid);
  assert.equal(verify([...rows,rollback]),'synthetic-maintenance');
  for(const entry of [{id:'other'},{phase:'FAILED'},{owner:'other'},{closed:false}]) {
    assert.throws(()=>verify([...rows,{...rollback,...entry}]));
  }
  assert.throws(()=>verify([...rows,rollback,rollback]));
  assert.throws(()=>verify([...rows,rollback],'16384'));
  assert.throws(()=>verify([...rows.slice(1),rollback]));
});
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
