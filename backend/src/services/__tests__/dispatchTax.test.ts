import assert from 'node:assert/strict';
import test from 'node:test';
import { assessDispatchTax } from '../salesDispatchInvoice/dispatchTax';

test('a commercial trip can post its full amount with no assessment when there is no rule',()=>{
  assert.equal(assessDispatchTax([100n],[]),null);
});

const rule={invoicePattern:'ORIGINAL',code:'sale',version:1,components:{rateBasisPoints:2500},
  allocationRule:'INCLUSIVE',roundingRule:'HALF_UP_IRR',citation:'test',exempt:false,exemptionReason:null};

test('a unique inclusive assessment preserves exact gross across lines',()=>{
  const assessment=assessDispatchTax([100n,125n],[rule]);
  assert.deepEqual(assessment?.map(line=>[line.netRials,line.taxRials,line.taxRule.id]),[[80n,20n,'sale'],[100n,25n,'sale']]);
});

test('defer the entire portion if tax would increase the price or a single line cannot reconcile',()=>{
  assert.equal(assessDispatchTax([100n],[{...rule,allocationRule:'PER_LINE'}]),null);
  assert.equal(assessDispatchTax([100n,2n],[rule]),null);
  assert.equal(assessDispatchTax([100n],[rule,rule]),null);
  assert.equal(assessDispatchTax([100n],[{...rule,components:{rateBasisPoints:null}}]),null);
  assert.equal(assessDispatchTax([100n],[{...rule,exempt:true}]),null);
});
