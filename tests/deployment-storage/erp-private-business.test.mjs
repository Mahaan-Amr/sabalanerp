import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkpointCanonicalBytes} from '../../deploy/scripts/online-checkpoint-finalization.mjs';
import {createHash} from 'node:crypto';
import {createPrivateBusiness} from '../../deploy/scripts/erp-private-business.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const expansion = {sqlSha256:sha('ALTER TABLE "sales_contracts" ADD COLUMN "privateQualificationMarker" TEXT;')};
test('an unrelated migration cannot authorize a private sales contract write',()=>{
  assert.throws(()=>createPrivateBusiness({expansion:{sqlSha256:sha('other')}}),/ERP_PRIVATE_SALES_EXPANSION_REQUIRED/);
});

const green={commit:'a'.repeat(40)},blue={commit:'b'.repeat(40)};
function scenario(lose=false,api=false) {
  const writes=[];
  const owner={databaseName:'qa_application_native_'+'a'.repeat(32),databaseOid:'11',systemIdentifier:'22'};
  const checkpoint={deploymentId:'private',releaseId:'green',localVerified:true,remoteVerified:true,
    targetCommit:green.commit,captureMethod:'ONLINE_COHERENT_WAL',independentRestoreVerified:true,
    sourceDatabase:{name:owner.databaseName,systemIdentifier:'22',oid:'11'},restoreVerified:true,
    manifestReadable:true,compatibility:{local:{compatible:true},remote:{compatible:true}}};
  Object.assign(owner,{deploymentId:'private',releaseId:'green',leaseToken:'secret',
    checkpointSha256:sha(checkpointCanonicalBytes(checkpoint))});
  const postgres={port:5432,user:'qa',password:'fake',ca:'test'};
  const fixture={title:'Synthetic Green ERP contract',departmentId:'erp_road_fixture_department',
    customerId:'erp_road_fixture_customer',totalAmount:23071875,contractData:{
      projectId:'erp_road_fixture_project',products:[{productId:'erp_road_fixture_product_1'}]}};
  const contractNumber='123456';
  const notice={id:'notice',contractId:'sale',attemptCount:1,status:'SENT',attempts:[
    {sequence:1,id:'attempt',status:'SENT',phoneNumber:'09000000002',providerMessageId:'123456789'}]};
  const receipts=[];
  const file=Buffer.from('%PDF-1.4\n...\n%%EOF');
  const sale={...fixture,id:'sale',status:'DRAFT',contractNumber,createdBy:'erp_road_native_fixture_admin'};
  class Client {
    on() {}
    async connect() {}
    async end() {}
    async query(sql,values) {
      if (['BEGIN','COMMIT','ROLLBACK'].includes(sql)) return {command:sql};
      if (sql.startsWith('SET LOCAL')) return {};
      if (sql.includes('deployment_operations')) {
        assert.match(sql,/FOR UPDATE/);
        assert.deepEqual(values,['private','green',green.commit,'secret',phase]);
        this.locked=true;
        return {rows:lose==='sql'?[]:[{checkpointJson:checkpoint,database:owner.databaseName,system:'22',oid:'11'}]};
      }
      if (sql.includes('current_database')) return {rows:[{databaseName:owner.databaseName,
        systemIdentifier:'22',databaseOid:'11',user:'qa'}]};
      assert.ok(this.locked);
      if (sql.includes('INSERT INTO public.contract_public_confirmations')) {
        assert.equal(values.at(-2),api?'notes':'privateQualificationMarker');
        assert.equal(values.at(-1),sale.notes);
        writes.push('confirmation');return {rows:[{id:'road-qa-confirmation-sale'}]};}
      if (sql.includes('public.contract_cancellation_notices')) return {rows:[structuredClone(notice)]};
      throw Error(sql);
    }
  }
  async function request(slot,{path,method,body,headers}) {
    const json=(data,status=200)=>({status,body:Buffer.from(JSON.stringify({success:true,data}))});
    if (path.endsWith('/acquire')) return json({session:{leaseToken:'lease'}});
    if (path==='/api/sales/contracts') {
      assert.equal(method,'POST');
      assert.equal(headers['x-contract-lease-token'],'lease');
      writes.push('create');
      sale.notes=JSON.parse(body).notes;
      if (!api) sale.privateQualificationMarker=sale.notes;
      return json(sale,201);
    }
    if (path.endsWith('/cancel')) {
      writes.push('cancel');
      sale.status='CANCELLED';
      receipts.push({contractNumber,providerMessageId:123456789,sequence:1,mobile:'09000000002',
        templateId:774074,path:'/send/verify',remoteIp:'127.0.0.1',workedAt:new Date().toISOString()});
      return json({contractId:'sale',status:'CANCELLED'});
    }
    if (path.endsWith('/pdf')) return json({fromCache:false,url:'http://localhost/files/contracts/sales_contract_123456_1234567890000.pdf'});
    if (path==='/files/contracts/sales_contract_123456_1234567890000.pdf') return {status:200,body:file};
    if (path.endsWith('/cancellation-notice')) return json(notice);
    assert.equal(path,'/api/sales/contracts/sale');
    return json({...sale,privateQualificationMarker:slot===blue?undefined:sale.privateQualificationMarker});
  }
  let phase;
  async function check(expected) {
    phase=expected;
    if (lose===true && writes.length) throw Error('ERP_PRIVATE_LEASE_LOST');
    return checkpoint;
  }
  return {writes,check,sale,receipts,file,business:createPrivateBusiness({request,owner,postgres,fixture,
    ...(api?{stage:'api',apiLedgerSha256:sha('ledger')}:{expansion}),
    provider:{read:async()=>structuredClone(receipts)},candidateCommit:green.commit,servingCommit:blue.commit},Client)};
}

test('green creates and cancels one sale, blue reads its persisted PDF and delivered notice without the new field',async()=>{
  const {sale,file,business,check}=scenario();
  const {id,value,dataSha256,fileSha256,jobId}=await business.acknowledge(green,check);
  assert.match(value,/^road-qa-/);
  assert.equal(value,sale.privateQualificationMarker);
  assert.equal(fileSha256,sha(file));
  assert.equal(jobId,'notice');
  assert.deepEqual(await business.observeWrite(blue,id,check),{id,commit:blue.commit,dataSha256,fileSha256,jobId,effects:1});
});

test('a duplicate provider receipt or replay fails closed even when the API reports one delivery',async()=>{
  const {business,receipts,check}=scenario();
  const {id}=await business.acknowledge(green,check);
  receipts.push({...receipts[0],sequence:2});
  await assert.rejects(business.observeWrite(blue,id,check),/ERP_PRIVATE_EFFECT_COUNT/);
  await assert.rejects(business.acknowledge(green,check),/ERP_PRIVATE_WRITE_ALREADY_ATTEMPTED/);
});

import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {startPrivateProviders} from '../../deploy/scripts/erp-private-provider.mjs';

async function providers(monitor,custody=new Map()) {
  const containers={jobs:'a'.repeat(64),greenJobs:'b'.repeat(64),returnJobs:'c'.repeat(64)};
  const reports=[[],[{sequence:1}],[]];
  let index=0;
  function launch() {
    const rows=reports[index++];
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    const reply=event=>child.stdout.write(JSON.stringify(event)+'\n');
    queueMicrotask(()=>{monitor?.abort();reply({ready:true});});
    child.stdin.on('data',()=>reply({receipts:rows}));
    child.stdin.on('end',()=>{reply({final:rows});child.stdout.end();child.emit('close',0,null);});
    return child;
  }
  const provider=await startPrivateProviders({containers,custody,ownership:monitor?.signal},launch);
  return {provider,custody,reports};
}

test('loss awaiting first provider readiness blocks the next sink and retains custody',async()=>{
  const custody=new Map();
  await assert.rejects(providers(new AbortController(),custody),{name:'AbortError'});
  assert.deepEqual([...custody.keys()],['jobs']);
});

test('only green worker may deliver and the final provider check catches a late return-worker send',async()=>{
  const {provider,custody,reports}=await providers();
  assert.deepEqual(await provider.read(),[{sequence:1}]);
  reports[2].push({sequence:1});
  await assert.rejects(provider.close(),/ERP_PRIVATE_WRONG_WORKER/);
  assert.equal(custody.size,3);
});

test('provider shutdown requires a prior receipt observed while the green API was active',async()=>{
  const {provider,custody}=await providers();
  await assert.rejects(provider.close(),/ERP_PRIVATE_PROVIDER_UNOBSERVED/);
  assert.deepEqual(await provider.read(),[{sequence:1}]);
  await provider.close();
  assert.equal(custody.size,0);
});

test('authority lost after creation blocks confirmation and cancellation',async()=>{
  const {business,writes,check}=scenario(true);
  await assert.rejects(business.acknowledge(green,check),/ERP_PRIVATE_LEASE_LOST/);
  assert.deepEqual(writes,['create']);
});

test('lost operation lock after creation blocks confirmation and cancellation',async()=>{
  const {business,writes,check}=scenario('sql');
  await assert.rejects(business.acknowledge(green,check),/ERP_PRIVATE_OWNERSHIP_CHANGED/);
  assert.deepEqual(writes,['create']);
});

test('API-only sales qualification binds the existing notes and reads the same PDF through blue',async()=>{
  const {sale,file,business,check}=scenario(false,true);
  const {id,value,dataSha256,fileSha256,jobId}=await business.acknowledge(green,check);
  assert.equal(value,sale.notes);
  assert.equal(fileSha256,sha(file));
  assert.deepEqual(await business.observeWrite(blue,id,check),{id,commit:blue.commit,dataSha256,fileSha256,jobId,effects:1});
  sale.notes='changed';
  await assert.rejects(business.observeWrite(blue,id,check),/strictly deep-equal/);
});
