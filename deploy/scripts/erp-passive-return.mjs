// Correlate passive observations of the first paired API transition only.
// Input files are unsigned diagnostics. Never consume this in an admission gate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {reviewErpFleet} from './erp-fleet-review.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const hash = /^[a-f0-9]{64}$/;
export function load(path) {
  assert.ok(statSync(path).isFile() && statSync(path).size <= 16384);
  return JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
}

export function verifyPassiveRoute(worker,candidate,blue,green,back) {
  const fleet = reviewErpFleet('.', {browser:worker,api:worker,worker,candidate,retainedApis:[]});
  assert.equal(fleet.route,'private-qualification-only');
  assert.equal(fleet.source.reason,'same-runtime-first-pair');
  for (const point of [blue,green,back]) {
    assert.equal(point.format,'sabalan-passive-observation/v1');
    assert.equal(point.productionAdmission,false);
    assert.equal(point.topology,'edge');
    assert.equal(point.workerCommit,worker);
    assert.equal(point.continuity,blue.continuity);
    assert.equal(point.workerClaim,blue.workerClaim);
    assert.equal(point.heldSms,blue.heldSms);
    assert.ok(Number.isSafeInteger(point.observedAt));
    for (const key of ['arm','head','continuity','workerClaim']) assert.match(point[key],hash);
    assert.match(point.build,/^erp_[a-z0-9_-]{8,90}$/);
    const binding = point.binding;
    assert.equal(binding.buildId,point.build);
    assert.match(binding.image,/^sha256:[a-f0-9]{64}$/);
    assert.match(binding.browserManifestSha256,hash);
    const paired = point === green;
    assert.equal(binding.slotId,paired ? 'backend_api_' + sha(point.build) : 'backend_single');
    assert.equal(binding.manifestSha256,sha(binding.image + ':' + (paired ? candidate : worker)));
    assert.equal(point.apiCarriers,point === blue ? 0 : 1);
  }
  assert.equal(new Set([blue.head,green.head,back.head]).size,3);
  assert.equal(back.observedReturn,true);
  assert.equal(back.distinctApi,true);
  assert.equal(back.blueHead,blue.head);
  assert.ok(Array.isArray(back.greenHeads) && back.greenHeads.includes(green.head));
  assert.deepEqual(back.binding,blue.binding);
  assert.deepEqual(back.priorBinding,green.binding);
  assert.equal(blue.paired,false);
  assert.equal(green.paired,true);
  assert.equal(back.paired,false);
  assert.notEqual(blue.build,green.build);
  assert.equal(back.priorBuild,green.build);
  assert.ok(Number.isSafeInteger(blue.heldSms) && blue.heldSms >= 0);
  assert.ok(0 < blue.observedAt && blue.observedAt < green.observedAt &&
    green.observedAt < back.observedAt && back.observedAt - blue.observedAt <= 3600);
}

function correlate(worker,candidate,blue,green,back,inbox) {
  verifyPassiveRoute(worker,candidate,blue,green,back);
  assert.equal(inbox.phase,'return');
  assert.equal(inbox.productionAdmission,false);
  assert.equal(inbox.blue,blue.build);
  assert.equal(inbox.green,green.build);
  assert.equal(inbox.confirmedCloses,4);
  assert.equal(inbox.distinctConnections,4);
  assert.ok(Number.isSafeInteger(inbox.gapRows)&&inbox.gapRows>=1&&inbox.gapRows<=100);
  assert.equal(inbox.sameSession,true);
  assert.equal(inbox.sameNotification,true);
  assert.ok([inbox.started,inbox.greenAt,inbox.reconnectedAt,inbox.finished].every(Number.isSafeInteger));
  assert.ok(blue.observedAt * 1000 <= inbox.started && inbox.started < green.observedAt * 1000
    && green.observedAt * 1000 <= inbox.greenAt && inbox.greenAt < inbox.reconnectedAt
    && inbox.reconnectedAt < back.observedAt * 1000 && back.observedAt * 1000 <= inbox.finished
    && inbox.finished - blue.observedAt * 1000 <= 3600000);
  return {format:'sabalan-passive-return/v1',productionAdmission:false,
    worker,candidate,routeReturned:true,workerClaimUnchangedAtSamples:true,
    matchedGapRows:inbox.gapRows,distinctConnections:4,sameAuthorizedNotification:true,heldSms:blue.heldSms,
    providerDeliveryUniqueness:'unproven',allWritesPreserved:'unproven'};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length,8);
    console.log(JSON.stringify(correlate(process.argv[2],process.argv[3],...process.argv.slice(4).map(load))));
  } catch {
    console.error('ERP_PASSIVE_RETURN_INCONCLUSIVE');
    process.exitCode = 1;
  }
}
