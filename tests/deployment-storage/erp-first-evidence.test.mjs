import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyPrivateRun} from '../../deploy/scripts/erp-first-evidence.mjs';
import {sha} from '../../deploy/scripts/qualified-erp-artifacts.mjs';
const worker=sha('worker'),nonce=sha('session'),pin=sha('green'),claim=sha('claim').slice(0,48);
const image=x=>'sha256:'+sha(x);
const old={id:'erp_'+sha('a').slice(0,32),assets:1,sha256:sha('old')};
const fresh={id:'erp_'+sha('b').slice(0,32),assets:2,sha256:sha('fresh')};
const api='backend-api-'+sha(fresh.id).slice(0,48),ui='frontend-green';
const prior=['backend','frontend','nginx'].map(n=>[sha(n),image(n),'2026-01-01T00:00:00Z',42,0,'172.18.0.2']);
const context={worker,nonce,pin,old,fresh,green:'1'.repeat(40),sourceHash:sha('src'),
  blue:prior.map(x=>x.slice(0,2)),frontend:image(ui),backend:image(api)};
const run={
  intent:{mode:'observe',nonce,old,prior,ids:prior.map(x=>x[0]).sort(),worker,api,productionAdmission:false,
    spec:{pin,commit:context.green,sourceHash:context.sourceHash,buildId:fresh.id,service:ui,image:image(ui),
      slotId:'frontend_green_'+sha(fresh.id),predecessor:null}},
  'private-browser':fresh,
  parallel:{old,fresh,blue:prior[0],api:[sha(api),image(api),'2026-01-01T01:00:00Z',99,0,'172.18.0.6'],
    claim,run:{worker,schedulerStarted:false,phase:'listening'},productionAdmission:false},
  returned:{worker,prior,completed:true,productionAdmission:false}
};
for(const svc of [ui,api]){
  run['intent-'+svc]={svc,nonce,image:image(svc)};
  run['birth-'+svc]={id:sha(svc),image:image(svc)};
  run['stopped-'+svc]={id:sha(svc),exit:0,terminal:svc===ui?null:{instance:claim,phase:'QUIESCENT',
    databaseQuiet:true,nativeReaped:true,worker:{worker,phase:'drained',schedulerStarted:false}}};
}
test('only an unchanged Blue owner and a closed exact Green API count as private evidence',()=>{
  assert.equal(verifyPrivateRun(run,context).productionAdmission,false);
});
for(const [what,edit] of [
  ['missing process',x=>x.parallel.api[3]=null],
  ['missing address',x=>x.parallel.api.pop()],
  ['invalid start',x=>x.parallel.api[2]=null],
  ['foreign inventory',x=>x.intent.ids=[]],
  ['truncated baseline',x=>x.intent.prior[1].splice(2)],
  ['another worker',x=>x.parallel.run.worker=sha('other')],
  ['scheduler startup',x=>x.parallel.run.schedulerStarted=true],
  ['other API',x=>x.parallel.api[1]=image('different')],
  ['changed source',x=>x.intent.spec.commit='2'.repeat(40)],
  ['unsettled API',x=>x['stopped-'+api].terminal.databaseQuiet=false],
  ['missing closure',x=>delete x['stopped-'+ui]],
  ['different claim',x=>x.parallel.claim=sha('other')],
  ['replaced Blue',x=>x.returned.prior=x.returned.prior.slice(1)],
  ['incorrect browser',x=>x.parallel.fresh={...fresh,id:old.id}]
]) test('reject '+what,()=>{
  const copy=structuredClone(run); edit(copy);
  assert.throws(()=>verifyPrivateRun(copy,context));
});
