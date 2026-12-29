import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assertDispatchActivation,erpApiCarrierPlan} from '../../deploy/scripts/erp-api-carrier.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const buildId = 'erp_green_v2';
const image = 'sha256:'+'5'.repeat(64), commit='1'.repeat(40);
const workerSha256 = 'f'.repeat(64), edgeAddress='172.18.0.4';
const inputs = {image,commit,buildId,workerSha256,edgeAddress};
test('paired carriers must match the existing dispatch activation without granting control',()=>{
  const row={Mounts:[],Config:{Env:[
    'DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT=2026-01-01T04:30:00+03:30',
    'SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID=269419',
    'SMS_IR_ENVIRONMENT=production','SMS_IR_API_KEY=fixture','JWT_SECRET=fixture',
  ]}};
  const effective='2026-01-01T01:00:00.000Z';
  assertDispatchActivation(row,effective);
  assert.throws(()=>assertDispatchActivation(row,undefined),/ACTIVATION_UNPROVEN/);
  assert.throws(()=>assertDispatchActivation(row,'2026-01-01T01:00:01.000Z'),/ACTIVATION_UNPROVEN/);
  row.Config.Env.push('SABALAN_DIRECT_TARGET='+commit);
  assert.throws(()=>assertDispatchActivation(row,effective),/MAINTENANCE_CONTEXT/);
});
test('candidate endpoint and host grant are bound to an immutable API image and browser',()=>{
  const plan=erpApiCarrierPlan(inputs);
  assert.equal(plan.service,'backend-api-'+sha(buildId).slice(0,48));
  assert.equal(plan.grants,'/var/lib/sabalan-blue-green/api-grants/'+sha(buildId));
  assert.deepEqual(plan.binding,{slotId:'backend_api_'+sha(buildId),image,manifestSha256:sha(image+':'+commit)});
  for(const change of [{image:'current'},{edgeAddress:'127.0.0.1'},{workerSha256:''},{buildId:'../wrong'}]) {
    assert.throws(()=>erpApiCarrierPlan({...inputs,...change}));
  }
});

test('quiescence is accepted only during authenticated recovery and requires finished native and SQL drain',async()=>{
  const {verifyErpApiClaim} = await import('../../deploy/scripts/erp-api-carrier.mjs');
  const plan=erpApiCarrierPlan(inputs);
  const claim={format:'sabalan-runtime-native/v1',role:'erp-api',buildId,commit,edgeAddress,
    workerSha256,phase:'QUIESCENT',nativeReaped:true,databaseQuiet:true,nativeStatus:0};
  verifyErpApiClaim({claim,plan,interrupted:true});
  assert.throws(()=>verifyErpApiClaim({claim,plan}));
  for (const change of [{role:'standalone'},{nativeReaped:false},{databaseQuiet:false},{nativeStatus:1}]) {
    assert.throws(()=>verifyErpApiClaim({claim:{...claim,...change},plan,interrupted:true}));
  }
  const active={...claim,phase:'ACTIVE'};
  verifyErpApiClaim({claim:active,plan});
  assert.throws(()=>verifyErpApiClaim({claim:active,plan,interrupted:true}));
  assert.throws(()=>verifyErpApiClaim({claim:{...active,workerSha256:'0'.repeat(64)},plan}));
});

test('operator starts a private API with a read-only grant and shared business files but no worker lock authority',async()=>{
  const {erpApiCompose} = await import('../../deploy/scripts/erp-api-carrier.mjs');
  const plan=erpApiCarrierPlan(inputs);
  const backend={Config:{Env:['JWT_SECRET=example$secret','SABALAN_DATABASE_TRANSPORT=native-postgres-v1']},
    HostConfig:{GroupAdd:['100']},Mounts:[
      {Type:'volume',Name:'sabalanerp_recovery_coordination',Source:'/volumes/coord',Destination:'/app/recovery-coordination',RW:true},
      {Type:'volume',Name:'sabalanerp_backend_uploads',Destination:'/app/uploads',RW:true},
      {Type:'bind',Source:'/run/sabalan-postgres',Destination:'/run/sabalan-postgres',RW:false},
      {Type:'bind',Source:'/opt/sabalanerp/deploy/runtime-peer',Destination:'/run/sabalan-runtime',RW:false}
    ]};
  const compose=erpApiCompose({plan,backend,environment:{PERFORMANCE_RELEASE_COMMIT:commit,DEPLOYMENT_BACKEND_IMAGE:image}});
  const service=compose.services[plan.service];
  assert.equal(service.environment.BACKEND_RUNTIME_ROLE,'erp-api');
  assert.equal(service.environment.JWT_SECRET,'example$$secret');
  assert.equal(service.environment.ERP_API_WORKER_SHA256,workerSha256);
  assert.equal(service.ports,undefined);
  assert.ok(service.volumes.some(m=>m.target==='/run/sabalan-api-grants'&&m.read_only));
  assert.ok(service.volumes.some(m=>m.target==='/app/recovery-coordination'&&m.read_only));
  assert.ok(service.volumes.some(m=>m.source==='/volumes/coord/erp-api/'+sha(buildId)&&!m.read_only));
  assert.ok(service.volumes.some(m=>m.target==='/app/uploads'&&!m.read_only));
  assert.ok(!service.volumes.some(m=>m.target==='/run/sabalan-runtime'));
  assert.throws(()=>erpApiCompose({plan,backend,environment:{BACKEND_CONTROL_LOCK_FD:'9'}}));
  const composeAgain=()=>erpApiCompose({plan,backend,environment:{PERFORMANCE_RELEASE_COMMIT:commit,
    DEPLOYMENT_BACKEND_IMAGE:image}});
  for (const key of ['SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256']) {
    backend.Config.Env.push(key+'=');
    assert.throws(composeAgain,/ERP_API_MAINTENANCE_CONTEXT/);
    backend.Config.Env.pop();
  }
  backend.Mounts.push({Destination:'/run/sabalan-native-accounting.json'});
  assert.throws(composeAgain,/ERP_API_MAINTENANCE_CONTEXT/);
});

test('API preparation derives performance identity from both candidate images and the measured carrier graph',async()=>{
  const {erpApiEnvironment} = await import('../../deploy/scripts/erp-blue-green-preview.mjs');
  const plan=erpApiCarrierPlan(inputs);
  const backend={Config:{Env:['JWT_SECRET=sensitive','PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH='+'0'.repeat(64)]},
    HostConfig:{},Mounts:[{Type:'volume',Name:'sabalanerp_recovery_coordination',Source:'/volumes/coord',
      Destination:'/app/recovery-coordination',RW:true}]};
  const sourceHash='1'.repeat(64),frontend='sha256:'+'6'.repeat(64);
  const env=erpApiEnvironment({plan,backend,sourceHash,frontend});
  assert.equal(env.DEPLOYMENT_BACKEND_IMAGE,image);
  assert.equal(env.PERFORMANCE_RELEASE_FRONTEND_IMAGE,frontend);
  assert.equal(env.PERFORMANCE_RELEASE_SOURCE_HASH,sourceHash);
  assert.equal(env.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH,env.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH);
  assert.notEqual(env.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH,'0'.repeat(64));
  assert.ok(!JSON.stringify(env).includes('sensitive'));
  assert.throws(()=>erpApiEnvironment({plan,backend,sourceHash,frontend:'latest'}));
});
