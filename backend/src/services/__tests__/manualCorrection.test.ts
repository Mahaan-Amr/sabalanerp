import { strict as assert } from 'node:assert';
import test from 'node:test';
import { parseManualCorrection, planManualCorrection } from '../salesDispatchInvoice/manualCorrection';

const body = { commandId:'cmd1', expectedVoucherId:'sale', reason:'  توافق مشتری  ', totalRials:'۱۲۱۰' };
const sale = { id:'sale', open:true, hasReturn:false, rateBasisPoints:1000 };
test('manual portion total uses exact rials and retains the original tax rule', () => {
  const request = parseManualCorrection(body);
  assert.equal(request.reason,'توافق مشتری');
  assert.deepEqual(planManualCorrection(request,sale,[]),{net:1100n,tax:110n});
});

test('retry returns the original difference even after another change and rejects stale or conflicting requests', () => {
  const request=parseManualCorrection(body);
  const history=[{id:'first',sourcePayload:{manual:{...request,totalRials:'1210'}}},{id:'second',sourcePayload:{}}];
  assert.deepEqual(planManualCorrection(request,sale,history),{voucherId:'first',replayed:true});
  assert.throws(()=>planManualCorrection({...request,reason:'other'},sale,history),{code:'IDEMPOTENCY_KEY_REUSED'});
  assert.throws(()=>planManualCorrection({...request,commandId:'other'},sale,history),{code:'DISPATCH_CORRECTION_STALE'});
});
test('tax-deferred totals stay exact beyond safe integers and bad requests fail before posting', () => {
  const request=parseManualCorrection({...body,totalRials:'90071992547409930'});
  assert.deepEqual(planManualCorrection(request,{...sale,rateBasisPoints:null},[]),{net:90071992547409930n,tax:0n});
  for (const bad of [{reason:'   '},{totalRials:'0'},{totalRials:'1.2'},{totalRials:-3},{expectedVoucherId:''},{commandId:''}])
    assert.throws(()=>parseManualCorrection({...body,...bad}));
});
test('a closed period or dependent posted return blocks a fresh correction', () => {
  for (const blocked of [{open:false,hasReturn:false},{open:true,hasReturn:true}])
    assert.throws(()=>planManualCorrection(parseManualCorrection(body),{...sale,...blocked},[]),{code:'DISPATCH_CORRECTION_BLOCKED'});
});
