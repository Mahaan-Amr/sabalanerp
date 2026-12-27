// Diagnostics only. A window is not evidence that a specific user request succeeded.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {load,verifyPassiveRoute} from './erp-passive-return.mjs';

export function compareWindow(green,back,first,second) {
  const hex=/^[0-9a-f]{64}$/;
  assert.ok(['sabalan-write-window/v1','sabalan-write-window/v2','sabalan-write-window/v3'].includes(first.format));
  const groups=['attendance','events'];
  if(first.format!=='sabalan-write-window/v1') groups.push('deliveries','paper','notices','attempts');
  if(first.format==='sabalan-write-window/v3') groups.push(
    'buyerCodes','buyerAttempts','buyerSent','buyerRecoveries','smsIntents','smsAttempts','smsSent','smsUnknown');
  for(const [sample,route] of [[first,green],[second,back]]) {
    assert.equal(sample.format,first.format);
    assert.equal(sample.productionAdmission,false);
    assert.match(sample.arm,hex);
    assert.match(sample.database,hex);
    assert.equal(sample.arm,route.arm);
    assert.ok([sample.since,sample.until,sample.observed].every(Number.isSafeInteger));
    assert.ok(sample.since>0 && sample.since<sample.until && sample.until<sample.observed);
    assert.ok(sample.observed-sample.since<=3600000);
    for(const k of groups) {
      const {count,digest}=sample[k];
      assert.ok(Number.isInteger(count) && count>=0 && count<=10000);
      if(count) assert.match(digest,hex);
      else assert.equal(digest,null);
    }
  }
  assert.notEqual(first.arm,second.arm);
  assert.ok(first.since>=(green.observedAt+1)*1000 && first.observed<back.observedAt*1000);
  assert.ok(second.observed>=(back.observedAt+1)*1000);
  for(const k of ['since','until','database',...groups]) assert.deepEqual(first[k],second[k]);
  const count=groups.reduce((total,k)=>total+first[k].count,0);
  assert.ok(count>0,'ERP_EMPTY_WINDOW');
  return count;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length,9);
    const [worker,candidate,...files]=process.argv.slice(2);
    const [blue,green,back,first,second]=files.map(load);
    assert.equal(first.format,'sabalan-write-window/v3');
    verifyPassiveRoute(worker,candidate,blue,green,back);
    console.log(JSON.stringify({format:'sabalan-write-window-readback/v3',providerDeliveryUniqueness:'unproven',
      matchingObservations:compareWindow(green,back,first,second),productionAdmission:false,
      greenWriterAttribution:'unproven',allWritesPreserved:'unproven'}));
  }catch{console.error('ERP_WRITE_WINDOW_INCONCLUSIVE');process.exitCode=1}
}
