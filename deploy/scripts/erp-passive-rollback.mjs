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
  for (const key of ['write','file','effect']) {
    assert.match(before[key],/^[a-f0-9]{64}$/);
    assert.equal(before[key],after[key]);
  }
  assert.equal(new Set([before.write,before.file,before.effect]).size,3);
}

export function observeRollback(worker,candidate,blue,green,back,sample) {
  verifyPassiveRoute(worker,candidate,blue,green,back);
  verifyRollbackSample(blue,green,back,sample);
  return {format:'sabalan-passive-rollback/v1',productionAdmission:false,worker,candidate,
    blueHead:blue.head,greenHead:green.head,returnHead:back.head,heldSms:blue.heldSms,
    routeReturned:true,workerClaimUnchangedAtSamples:true,acknowledgedCancellationPreserved:true,
    sameStoredPdfBytes:true,sameSingleSentAttempt:true,providerDeliveryUniqueness:'unproven',
    allWritesPreserved:'unproven'};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length,8);
    console.log(JSON.stringify(observeRollback(...process.argv.slice(2,4),...process.argv.slice(4).map(load))));
  } catch {
    console.error('ERP_PASSIVE_ROLLBACK_INCONCLUSIVE');
    process.exitCode = 1;
  }
}
