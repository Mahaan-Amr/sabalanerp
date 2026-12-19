import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkpointCanonicalBytes,checkpointSha as sha} from '../../deploy/scripts/online-checkpoint-finalization.mjs';
import {runPrivateQualificationOwner} from '../../deploy/scripts/erp-private-owner.mjs';

function fixture(t) {
  const stat={dev:4n,ino:7n,uid:0n,nlink:1n,mode:0o600n,isFile:()=>true};
  const lock={held:true};
  const mock=(name,match,result)=>{
    const original=fs[name];
    t.mock.method(fs,name,(key,...args)=>match(key)?result(key):original(key,...args));
  };
  mock('fstatSync',x=>x===9,()=>stat);
  mock('lstatSync',x=>String(x).endsWith('deployment.lock'),()=>stat);
  mock('realpathSync',x=>String(x).endsWith('deployment.lock'),x=>x);
  mock('readFileSync',x=>x==='/proc/self/fdinfo/9',()=>lock.held?'lock: 1: FLOCK ADVISORY WRITE 31 00:01:7 0 EOF':'');
  const servingCommit='a'.repeat(40),candidateCommit='b'.repeat(40);
  const database={name:'qa_application_native_'+'1'.repeat(32),systemIdentifier:'321'};
  const checkpoint={deploymentId:'private',releaseId:'green',localVerified:true,remoteVerified:true,
    targetCommit:candidateCommit,captureMethod:'ONLINE_COHERENT_WAL',independentRestoreVerified:true,
    sourceDatabase:{...database,oid:'123'},restoreVerified:true,manifestReadable:true,
    compatibility:{local:{compatible:true},remote:{compatible:true}}};
  const owner={deploymentId:'private',releaseId:'green',systemIdentifier:'321',databaseName:database.name,
    databaseOid:'123',owner:'original',leaseToken:'secret',checkpointSha256:sha(checkpointCanonicalBytes(checkpoint))};
  const grants={};
  for (const key of ['blue','jobs','green','greenJobs','returnJobs']) {
    const green=key.startsWith('green'),jobs=key.toLowerCase().endsWith('jobs');
    const scope={format:'sabalan-online-runtime-scope/v2',runtimeId:sha(key),
      sourceCommit:green?candidateCommit:servingCommit,releaseId:green?'green':'blue',
      image:'sha256:'+sha(green?'green':'blue'),manifestSha256:sha(green?'green':'blue'),
      purpose:jobs?'jobs':'http',role:jobs?'control':'serving',worker:jobs?{inode:'12'}:null,
      database,admission:{scopeSha256:sha('shared')},gate:{inode:'10'},interlock:{inode:'11'},coordinationDirectory:'/shared'};
    grants[key]={scope,generation:1,sha256:sha(Buffer.concat([checkpointCanonicalBytes(scope),Buffer.from('\n')]))};
  }
  const session={host:'127.0.0.1',port:55432,user:'private',ssl:{rejectUnauthorized:true,ca:'local'},
    connection:{stream:{encrypted:true,authorized:true,remoteAddress:'127.0.0.1',remotePort:55432,
      getPeerCertificate:()=>({subjectaltname:'IP Address:127.0.0.1'})}},
    query:t.mock.fn(async()=>({rows:[{id:'private'}]}))};
  const monitor=new AbortController();
  const input={repository:process.cwd(),owner,servingCommit,candidateCommit,reviewSha256:sha('review'),
    postgres:{user:'private',port:55432,ca:'local'},session,advisory:{pid:1,birth:'original'},
    grants,grantsSha256:sha(checkpointCanonicalBytes(grants)),ownership:monitor.signal,
    readCheckpoint:t.mock.fn(async()=>checkpoint),probe:async()=>true,containers:{},
    custody:new Map(),business:{providerCustody:new Map()}};
  return {input,monitor,checkpoint,lock};
}

test('changed generation invalidates the independent grant pin before contacting the holder',async t=>{
  const {input}=fixture(t);
  input.grants.returnJobs.generation++;
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_GRANTS_CHANGED/);
  assert.equal(input.readCheckpoint.mock.callCount(),0);
});

test('loss of original custody during independent readback blocks the advisory query',async t=>{
  const {input,monitor,checkpoint}=fixture(t);
  input.readCheckpoint=async()=>{monitor.abort();return checkpoint;};
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_LEASE_LOST/);
  assert.equal(input.session.query.mock.callCount(),0);
});

test('stale operation heartbeat blocks native inspection despite a valid lease expiry',async t=>{
  const {input}=fixture(t);
  input.session.query=async sql=>({rows:sql.includes('"heartbeatAt"')?[]:[{id:'private'}]});
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_LEASE_LOST/);
});

test('a missing FD9 lock blocks independent readback',async t=>{
  const {input,lock}=fixture(t);
  lock.held=false;
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_LEASE_LOST/);
  assert.equal(input.readCheckpoint.mock.callCount(),0);
});

test('an intact digest cannot substitute for independent restore proof',async t=>{
  const {input,checkpoint}=fixture(t);
  checkpoint.independentRestoreVerified=false;
  input.owner.checkpointSha256=sha(checkpointCanonicalBytes(checkpoint));
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_LEASE_LOST/);
  assert.equal(input.session.query.mock.callCount(),0);
});

test('an owned operation with independent restore proof reaches native container validation',async t=>{
  const {input}=fixture(t);
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_DISTINCT_CONTAINERS_REQUIRED/);
  assert.equal(input.session.query.mock.callCount(),1);
});

test('even a pinned malformed grant cannot launch a provider',async t=>{
  const {input}=fixture(t);
  input.grants.jobs.scope.database.name='production';
  input.grantsSha256=sha(checkpointCanonicalBytes(input.grants));
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_DATABASE_CHANGED/);
  assert.equal(input.readCheckpoint.mock.callCount(),0);
});

// Substitute only the Linux Engine boundary in this test process. Production
// imports have no selectable runner and no hook to mint a terminal outcome.
for (const outcome of ['confirmed','wrongWorker','lostLease','api','apiDrift']) test(
  'terminal evidence under the original private lease: '+outcome,async t=>{
  const {registerHooks}=await import('node:module');
  const source=`
    import {createHash} from 'node:crypto';
    const sha=value=>createHash('sha256').update(value).digest('hex');
    export async function runNativePrivateExpansion({ownership,host,custody,grants,owner,servingCommit,apiLedgerSha256}) {
      if (!(ownership instanceof AbortSignal)) throw Error("ownership monitor missing");
      const phases=['ONLINE_EXPANDING','ONLINE_ACCEPTING','ONLINE_READY','ONLINE_PUBLISHING',
        'ONLINE_SERVING','ONLINE_ROLLBACK_PUBLISHING'];
      for(let i=1;i<phases.length;i++) await host.transition(phases[i-1],phases[i]);
      const closures={};
      for(const {scope:{runtimeId},generation} of Object.values(grants)) {
        custody.set(runtimeId,generation);
        closures[runtimeId]=sha(runtimeId);
      }
      const digest=key=>closures[grants[key].scope.runtimeId];
      const handoffs=[['greenJobs','jobs'],['returnJobs','greenJobs']].map(([key,prev])=>
        ({runtimeId:grants[key].scope.runtimeId,predecessor:digest(prev)}));
      const terminal={selector:{version:3,runtimeId:grants.blue.scope.runtimeId},closures,
        workerSha256:digest('${outcome==='wrongWorker'?'greenJobs':'returnJobs'}'),
        database:{...grants.blue.scope.database,oid:owner.databaseOid},
        readback:{id:'sale',commit:servingCommit,jobId:'notice',dataSha256:sha('sale'),fileSha256:sha('pdf'),effects:1}};
      const expansion=${outcome.startsWith('api')}?
        {stage:'api',ledgerSha256:${outcome==='apiDrift'}?sha('wrong'):apiLedgerSha256,applied:false,productionAdmission:false}:
        {migration:'20260101000000_sale',sqlSha256:sha('ddl'),applied:true,productionAdmission:false};
      const rollback={code:servingCommit,database:'retain-current',files:'retain-current',rowSha256:sha('row'),
        receiptSha256:sha('receipt'),productionAdmission:false};
      return {terminal,expansion,rollback,handoffs,productionAdmission:false};
    }`;
  const hooks=registerHooks({resolve(name,context,next) {
    if(name==='./erp-private-transport.mjs') return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)};
    return next(name,context);
  }});
  t.after(()=>hooks.deregister());
  const {runPrivateQualificationOwner:run}=await import('../../deploy/scripts/erp-private-owner.mjs?synthetic'+outcome);
  const {input,checkpoint,monitor}=fixture(t);
  if (outcome.startsWith('api')) input.apiLedgerSha256=sha('ledger');
  const phases=[];
  input.readCheckpoint=async({phase})=>{
    phases.push(phase);
    if (outcome==='lostLease' && input.custody.size) monitor.abort();
    input.grants.returnJobs.generation++;
    return checkpoint;
  };
  input.session.query=async(_sql,values)=>({rows:[values[13]?{phase:values[13]}:{id:'private'}]});
  if (outcome==='confirmed'||outcome==='api') {
    const result=await run(input);
    assert.equal(result.productionAdmission,false);
    assert.equal(result.status,'HELD');
    assert.equal(result.reason,'ERP_PRIVATE_ROLLBACK_RECONCILED');
  } else {
    await assert.rejects(run(input),outcome!=='lostLease'?/ERP_PRIVATE_TERMINAL_CHANGED/:/ERP_PRIVATE_LEASE_LOST/);
  }
  assert.equal(phases.at(-1),'ONLINE_ROLLBACK_PUBLISHING');
  assert.equal(input.custody.get(input.grants.returnJobs.scope.runtimeId),1);
  await assert.rejects(run({...input,grantsSha256:sha(checkpointCanonicalBytes(input.grants)),custody:new Map()}),
    /ERP_PRIVATE_SESSION_CONSUMED/);
});

test('loss during an advisory query latches the lease before native work',async t=>{
  const {input,monitor}=fixture(t);
  input.session.query=async()=>{monitor.abort();return {rows:[{id:'private'}]};};
  await assert.rejects(runPrivateQualificationOwner(input),/ERP_PRIVATE_LEASE_LOST/);
});
