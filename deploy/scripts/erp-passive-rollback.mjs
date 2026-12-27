// Unsigned, offline diagnostics only. No admission or return authority.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {load,verifyPassiveRoute} from './erp-passive-return.mjs';

export function verifyRollbackSample(blue,green,back,sample) {
  const {started,acknowledged,before,after} = sample;
  assert.equal(sample.format,'sabalan-passive-cancellation/v1');
  assert.equal(sample.productionAdmission,false);
  assert.equal(sample.green,green.build);
  assert.equal(sample.blue,blue.build);
  assert.equal(sample.greenHead,green.head);
  assert.equal(sample.returnHead,back.head);
  const times = [blue.observedAt*1000,green.observedAt*1000,started,acknowledged,
    before.from,before.until,back.observedAt*1000,after.from,after.until];
  assert.ok(times.every(t => Number.isSafeInteger(t) && t > 0 && t % 1000 === 0));
  assert.ok(times.every((t,i) => !i || times[i-1] <= t));
  assert.ok(started < acknowledged && before.until < back.observedAt*1000 &&
    after.until - blue.observedAt*1000 <= 3600000);
  for (const key of ['write','file','effect','link']) {
    assert.match(before[key],/^[a-f0-9]{64}$/);
    assert.equal(before[key],after[key]);
  }
  assert.equal(new Set([before.write,before.file,before.effect]).size,3);
}

export function verifyCancellationRows(blue,green,back,sample,first,second) {
  verifyRollbackSample(blue,green,back,sample);
  assert.notEqual(green.arm,back.arm);
  assert.notEqual(green.head,back.head);
  for(const [row,point] of [[first,green],[second,back]]) {
    assert.equal(row.format,'sabalan-cancellation-rows/v2');
    assert.equal(row.template,774074);
    assert.equal(row.providerReferenceCount,1);
    assert.equal(row.productionAdmission,false);
    for(const key of ['database','digest','link','head','arm','greenHead'])
      assert.match(row[key],/^[a-f0-9]{64}$/);
    assert.equal(row.arm,point.arm);
    assert.equal(row.head,point.head);
    assert.equal(row.greenHead,green.head);
    assert.equal(row.link,sample.before.link);
    assert.equal(row.matches,1);
    assert.equal(row.since,sample.started+1001);
    assert.equal(row.until,sample.acknowledged+1000);
    assert.ok(Number.isSafeInteger(row.observed)&&row.since<row.until&&row.until<row.observed);
    assert.ok(row.observed-blue.observedAt*1000<=3600000);
  }
  assert.ok(first.observed>=sample.before.until && first.observed<back.observedAt*1000);
  assert.ok(second.observed>=Math.max(sample.after.until,back.observedAt*1000+15000));
  assert.equal(first.database,second.database);
  assert.equal(first.digest,second.digest);
}

export function observeRollback(worker,candidate,blue,green,back,sample,...reads) {
  verifyPassiveRoute(worker,candidate,blue,green,back);
  verifyRollbackSample(blue,green,back,sample);
  assert.ok(reads.length===0||reads.length===2);
  if(reads.length) verifyCancellationRows(blue,green,back,sample,...reads);
  return {sampledDatabaseRows:reads.length?'matched':'unproven',
    cancellationProviderReference:reads.length?'unique-at-samples':'unproven',
    format:'sabalan-passive-rollback/v1',productionAdmission:false,worker,candidate,
    blueHead:blue.head,greenHead:green.head,returnHead:back.head,heldSms:blue.heldSms,
    routeReturned:true,workerClaimUnchangedAtSamples:true,acknowledgedCancellationPreserved:true,
    sameStoredPdfBytes:true,sameSingleSentAttempt:true,providerDeliveryUniqueness:'unproven',
    allWritesPreserved:'unproven'};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.ok([8,10].includes(process.argv.length));
    console.log(JSON.stringify(observeRollback(...process.argv.slice(2,4),...process.argv.slice(4).map(load))));
  } catch {
    console.error('ERP_PASSIVE_ROLLBACK_INCONCLUSIVE');
    process.exitCode = 1;
  }
}
