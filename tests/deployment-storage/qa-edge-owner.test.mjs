import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedOwner,verifiedRestoredOwner,verifiedFallbackOwner} from '../../deploy/scripts/qa-edge-owner.mjs';

const rows=Array.from({length:6},(_,i)=>({
  id:'stage-'+i,owner:'synthetic-maintenance',closed:true,verified:true,
  phase:i===5?'SYNTHETIC_RUNTIME_VERIFIED':'SYNTHETIC_MIGRATIONS_VERIFIED',
}));
const ids=rows.map(r=>r.id);
test('fallback only accepts the proven initial Blue head and eight exact terminal operations',()=>{
  const rollback={id:'deploy-20261228T075426Z-caca19d07bd868e8-release',phase:'ROLLED_BACK',closed:true,owner:'synthetic-maintenance',verified:null};
  const adoption={...rollback,id:'deploy-20261228T080703Z-94fa14dfc4bfa7ea-release',phase:'COMPLETED',verified:true};
  const head={generation:1,publicationSha256:'c0cf1150c712884753be9349c416fbdd181f218a28ff90e022a54ae826dcf211'};
  const check=(r,h=head)=>verifiedFallbackOwner(r,ids,'154723',h);
  const all=[...rows,rollback,adoption];
  assert.equal(check(all),'synthetic-maintenance');
  for(const key of Object.keys(adoption)) assert.throws(()=>check([...rows,rollback,{...adoption,[key]:null}]));
  assert.throws(()=>check(all.slice(1)));
  assert.throws(()=>check([...all,adoption]));
  assert.throws(()=>check(all,{...head,generation:2}));
  assert.throws(()=>check(all,{...head,publicationSha256:'0'.repeat(64)}));
});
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
