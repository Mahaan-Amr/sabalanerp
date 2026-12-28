import assert from 'node:assert/strict';
import test from 'node:test';
import {assertPaperArchive} from '../../deploy/scripts/erp-edge-qa-capacity.mjs';

const green = {commit:'0607764cfee13baed3ee7638acd966e5e711daaf', tree:'f1e8204c77a2ce6d9377c0fb844ecec4f464e6bb'};
const pin='3d133cc818d346ba28afe44d25f6810715f957cecc4313e4bf9409a7bd5d380e';

test('bind the 558 Green archive to its exact digest, commit and tree',()=>{
  assertPaperArchive(green,pin);
  assert.throws(()=>assertPaperArchive(green,'21ab0d15bb0c2805f9f7715571eceac6f504c1e0230c761989974206f9fe421a'));
  assert.throws(()=>assertPaperArchive({...green,tree:'0'.repeat(40)},pin));
  assert.throws(()=>assertPaperArchive({...green,commit:'c7cc8358d2a742f1d1623508d14060eabdbc0585'},pin));
});
