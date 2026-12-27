// Private observations are never production decisions. No routing writer here.
import {isIP} from 'node:net';
import assert from 'node:assert/strict';
import {sha} from './qualified-erp-artifacts.mjs';
import {erpFrontendSlotId} from './erp-frontend-slots.mjs';

export function receiptNames(build) {
  const api='backend-api-'+sha(build).slice(0,48);
  return ['intent','intent-frontend-green','birth-frontend-green','private-browser',
    'intent-'+api,'birth-'+api,'parallel','stopped-'+api,'stopped-frontend-green','returned'];
}

export function verifyPrivateRun(run,context) {
  const {nonce,pin,worker,blue,old,fresh,green,sourceHash,frontend,backend}=context;
  const ui='frontend-green', api='backend-api-'+sha(fresh.id).slice(0,48);
  assert.deepEqual(Object.keys(run).sort(),receiptNames(fresh.id).sort());
  const {intent,parallel,returned}=run;
  for(const record of [intent,parallel,returned]) assert.equal(record.productionAdmission,false);
  assert.equal(intent.mode,'observe');
  assert.equal(intent.nonce,nonce);
  assert.equal(intent.api,api);
  assert.equal(intent.worker,worker);
  assert.notEqual(fresh.id,old.id);
  for(const [key,value] of Object.entries({pin,commit:green,sourceHash,buildId:fresh.id,
    slotId:erpFrontendSlotId(ui,fresh.id),service:ui,image:frontend,predecessor:null}))
    assert.equal(intent.spec[key],value);
  assert.equal(blue.length,3);
  assert.deepEqual(intent.ids,[...new Set(intent.ids)].sort());
  assert.equal(intent.prior.length,3);
  for(const row of [...intent.prior,parallel.api]) {
    assert.ok(Array.isArray(row)&&row.length===6);
    const [id,image,start,pid,restarts,address]=row;
    assert.match(id,/^[a-f0-9]{64}$/);
    assert.match(image,/^sha256:[a-f0-9]{64}$/);
    assert.ok(typeof start==='string' && Number.isFinite(Date.parse(start)));
    assert.ok(Number.isSafeInteger(pid)&&pid>0&&Number.isSafeInteger(restarts)&&restarts>=0);
    assert.ok(isIP(address));
  }
  assert.ok(intent.prior.every(([id])=>intent.ids.includes(id)));
  assert.deepEqual(intent.prior.map(x=>x.slice(0,2)),blue);
  assert.deepEqual(parallel.blue,intent.prior[0]);
  assert.deepEqual(intent.old,old);
  assert.deepEqual(parallel.old,old);
  assert.deepEqual(run['private-browser'],fresh);
  assert.deepEqual(parallel.fresh,fresh);
  assert.deepEqual(parallel.run,{worker,phase:'listening',schedulerStarted:false});
  assert.match(parallel.claim,/^[a-f0-9]{48}$/);
  const ids=new Set(intent.ids);
  for(const [svc,image] of [[ui,frontend],[api,backend]]) {
    assert.deepEqual(run['intent-'+svc],{svc,image,nonce});
    const birth=run['birth-'+svc],stop=run['stopped-'+svc];
    assert.match(birth.id,/^[a-f0-9]{64}$/);
    assert.ok(!ids.has(birth.id)); ids.add(birth.id);
    assert.equal(birth.image,image);
    assert.equal(stop.id,birth.id);
    assert.equal(stop.exit,0);
    if(svc===ui) assert.equal(stop.terminal,null);
    else {
      assert.deepEqual(parallel.api.slice(0,2),[birth.id,image]);
      assert.equal(parallel.api[4],0);
      assert.deepEqual(stop.terminal,{instance:parallel.claim,phase:'QUIESCENT',databaseQuiet:true,
        nativeReaped:true,worker:{phase:'drained',schedulerStarted:false,worker}});
    }
  }
  assert.equal(returned.completed,true);
  assert.equal(returned.worker,worker);
  assert.deepEqual(returned.prior,intent.prior);
  return {productionAdmission:false,privateApiClosed:true,worker,builds:[old.id,fresh.id]};
}
