import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {isDeepStrictEqual} from 'node:util';
import {checkpointCanonicalBytes,checkpointSha} from './online-checkpoint-finalization.mjs';
import {assertPrivateCheckpoint,openPrivateExpansion} from './erp-private-expansion.mjs';
import {reviewMigrationFleet,verifyRetainedExpansionReturn} from './erp-migration-review.mjs';

function validateGrants({blue,jobs,green,greenJobs,returnJobs},owner,servingCommit,candidateCommit) {
  const ids=new Set();
  for (const grant of [blue,jobs,green,greenJobs,returnJobs]) {
    const isJobs=grant!==blue && grant!==green;
    const slot=grant===green || grant===greenJobs?green:blue;
    const {scope,generation,sha256}=grant;
    assert.deepEqual(scope.database,{name:owner.databaseName,systemIdentifier:owner.systemIdentifier},
      'ERP_PRIVATE_DATABASE_CHANGED');
    assert.equal(checkpointSha(Buffer.concat([checkpointCanonicalBytes(scope),Buffer.from('\n')])),sha256);
    assert.ok(Number.isSafeInteger(generation) && generation>0);
    assert.equal(scope.format,'sabalan-online-runtime-scope/v2');
    assert.match(scope.runtimeId,/^[a-f0-9]{64}$/);
    ids.add(scope.runtimeId);
    assert.match(scope.image,/^sha256:[a-f0-9]{64}$/);
    assert.match(scope.manifestSha256,/^[a-f0-9]{64}$/);
    assert.equal(scope.sourceCommit,slot===green?candidateCommit:servingCommit);
    assert.equal(scope.purpose,isJobs?'jobs':'http');
    assert.equal(scope.role,isJobs?'control':'serving');
    assert.ok(isJobs?scope.worker?.inode:scope.worker===null);
    if (isJobs) assert.deepEqual(scope.worker,jobs.scope.worker);
    for (const key of ['releaseId','image','manifestSha256']) assert.equal(scope[key],slot.scope[key]);
    for (const name of ['admission','gate','interlock','coordinationDirectory']) {
      assert.ok(scope[name]);
      assert.deepEqual(scope[name],blue.scope[name]);
    }
  }
  assert.equal(ids.size,5);
  assert.equal(green.scope.releaseId,owner.releaseId);
  assert.notEqual(blue.scope.releaseId,green.scope.releaseId);
  assert.notEqual(blue.scope.image,green.scope.image);
}

async function bounded(work) {
  let timer;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('ERP_PRIVATE_RUNTIME_TIMEOUT')),270000);
    })]);
  } finally { clearTimeout(timer); }
}

// The original host retains custody of every handle on error. Never synthesize
// a terminal event, kill a stalled guardian or replace a missing worker.
async function launch(host,grant,predecessor='first') {
  const {runtimeId,image,purpose,sourceCommit}=grant.scope;
  const argv=['/usr/bin/python3','-I','-B','/app/scripts/online-runtime-owner.py',
    '/usr/local/bin/node','/app/dist/privateRuntimeEntry.js',purpose,String(grant.generation),predecessor];
  const child=await host.spawn(structuredClone(grant),argv);
  let failure;
  const failed=new Promise((_,reject)=>{
    const fail=error=>{failure=error;reject(error);};
    for (const stream of [child,child.stdin,child.stdout]) stream.on('error',fail);
  });
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  async function* events() {
    for await (const line of lines) {
      const prefix='SABALAN_PRIVATE_RUNTIME ';
      if (line.startsWith(prefix)) yield JSON.parse(line.slice(prefix.length));
    }
  }
  const frames=events();
  const next=()=>bounded(Promise.race([failed,frames.next()]));
  const {value:ready}=await next();
  const address=ready?.address;
  if (purpose==='http') {
    assert.ok(address?.address==='127.0.0.1' && address.family==='IPv4' &&
      Number.isInteger(address.port) && address.port>0 && address.port<=65535);
  } else assert.equal(address,null);
  const expected={runtimeId,image,purpose,scopeSha256:grant.sha256,address,productionAdmission:false};
  assert.deepEqual(ready,{...expected,event:'READY'});
  const live=()=>{
    if (failure) throw failure;
    assert.ok(child.exitCode===null && child.signalCode===null && !child.stdin.destroyed &&
      !child.stdout.destroyed,'ERP_PRIVATE_RUNTIME_LOST');
  };
  live();
  const slot={runtimeId,commit:sourceCommit,address};
  await host.verifyActive(structuredClone(grant),child,structuredClone(slot));
  live();
  return {
    slot,live,
    async drain() {
      live();
      child.stdin.end('DRAIN '+grant.sha256+'\n');
      assert.deepEqual((await next()).value,{...expected,event:'DRAINED'});
      assert.ok((await next()).done);
      assert.deepEqual(await bounded(Promise.race([failed,closed])),{code:0,signal:null});
      const terminal=await host.verifyQuiescence(structuredClone(grant),child);
      assert.ok(Buffer.isBuffer(terminal) && terminal.length>0,'ERP_PRIVATE_DRAIN_UNPROVEN');
      return checkpointSha(terminal);
    },
  };
}

// Only the native transport can bind the original host object to its private
// process custody. A supplied inventory (even []) or an observer on the
// request is not evidence. Load lazily because the transport imports us.
async function bindPrivateFleet(host,grants,input) {
  const transport=await import('./erp-private-transport.mjs');
  assert.equal(typeof transport.privateExpansionFleetFor,'function','ERP_PRIVATE_FLEET_CUSTODY_REQUIRED');
  const fleet=await transport.privateExpansionFleetFor(host);
  assert.equal(typeof fleet?.readInventory,'function','ERP_PRIVATE_FLEET_CUSTODY_REQUIRED');
  const snapshot=async ()=>structuredClone(await fleet.readInventory());
  const initial=await snapshot();
  const {blue,jobs,green,greenJobs,returnJobs}=grants;
  assert.ok(isDeepStrictEqual(initial.grants,{blue,jobs,green,greenJobs,returnJobs}),
    'ERP_PRIVATE_FLEET_GRANTS_CHANGED');
  assert.ok(Array.isArray(initial.retained) && initial.retained.length<=255,'ERP_PRIVATE_READERS_REQUIRED');
  const ids=new Set(Object.values(initial.grants).map(grant=>grant.scope.runtimeId));
  const readers=new Map();
  for (const {scope,generation,sha256} of initial.retained) {
    const {runtimeId,sourceCommit:commit,image,manifestSha256}=scope;
    assert.ok(scope.format==='sabalan-online-runtime-scope/v2' && scope.purpose==='http' &&
      scope.role==='serving' && scope.worker===null && Number.isSafeInteger(generation) && generation>0);
    assert.equal(checkpointSha(Buffer.concat([checkpointCanonicalBytes(scope),Buffer.from('\n')])),sha256);
    for (const key of ['database','admission','gate','interlock','coordinationDirectory']) {
      assert.deepEqual(scope[key],blue.scope[key],'ERP_PRIVATE_READER_BOUNDARY_CHANGED');
    }
    assert.match(runtimeId,/^[a-f0-9]{64}$/);
    assert.match(commit,/^[a-f0-9]{40}$/);
    assert.match(image,/^sha256:[a-f0-9]{64}$/);
    assert.match(manifestSha256,/^[a-f0-9]{64}$/);
    // The return verifier addresses one reader per commit. Never collapse
    // distinct physical readers onto a single observation.
    assert.ok(!ids.has(runtimeId) && !readers.has(commit) &&
      commit!==input.servingCommit && commit!==input.candidateCommit,'ERP_PRIVATE_READER_AMBIGUOUS');
    ids.add(runtimeId);
    readers.set(commit,runtimeId);
  }
  if (readers.size) assert.equal(typeof fleet.observeRetained,'function','ERP_PRIVATE_READER_UNAVAILABLE');
  const report=reviewMigrationFleet(input.repository,{
    api:blue.scope.sourceCommit,worker:jobs.scope.sourceCommit,candidate:green.scope.sourceCommit,
    retainedApis:[...readers.keys()],
  },input.reviewFile,input.reviewSha256);
  assert.ok(report.route==='private-expansion-only' && report.candidateWorkers===true,
    'ERP_PRIVATE_FLEET_EXPANSION_UNPROVEN');
  return {
    report,
    retained:initial.retained,
    async check() {
      assert.ok(isDeepStrictEqual(await snapshot(),initial),'ERP_PRIVATE_FLEET_CHANGED');
    },
    async observe(commit,id,check) {
      const runtimeId=readers.get(commit);
      assert.ok(runtimeId,'ERP_PRIVATE_READER_UNKNOWN');
      await check('ONLINE_ROLLBACK_PUBLISHING');
      const result=structuredClone(await fleet.observeRetained(runtimeId,id,check));
      await check('ONLINE_ROLLBACK_PUBLISHING');
      return result;
    },
  };
}

// Private capability only. The host supplies the original lease, independent
// readback, isolated image process transport and authenticated API scenario.
export async function runPrivateExpansion({host,grants:inputGrants,...input}) {
  const grants=structuredClone(inputGrants);
  const {blue,jobs,green,greenJobs,returnJobs}=grants;
  const {servingCommit,candidateCommit,reviewSha256}=input;
  const owner=structuredClone(input.owner);
  validateGrants(grants,owner,servingCommit,candidateCommit);
  const fleet=await bindPrivateFleet(host,grants,input);
  let phase='ONLINE_EXPANDING';
  const pins={servingCommit,candidateCommit,reviewSha256,deploymentId:owner.deploymentId,
    releaseId:owner.releaseId,systemIdentifier:owner.systemIdentifier,checkpointSha256:owner.checkpointSha256};
  const active=new Set();
  async function revalidate() {
    const checkpoint=await host.revalidate({...pins,phase});
    assertPrivateCheckpoint(checkpoint,candidateCommit,owner);
    await fleet.check();
    for (const process of active) process.live();
    return checkpoint;
  }
  async function transition(to) {
    await revalidate();
    await host.transition(phase,to);
    phase=to;
    await revalidate();
  }
  async function start(grant,predecessor) {
    if (grant.scope.purpose==='jobs') await checkEpoch(current);
    else await revalidate();
    const process=await launch(host,grant,predecessor);
    active.add(process);
    return process;
  }
  async function drain(process) {
    await revalidate();
    const terminal=await process.drain();
    active.delete(process);
    return terminal;
  }
  const initial={version:1,runtimeId:blue.scope.runtimeId};
  const candidate={version:2,runtimeId:green.scope.runtimeId};
  const returned={version:3,runtimeId:blue.scope.runtimeId};
  async function checkEpoch(expected) {
    await revalidate();
    assert.deepEqual(await host.readEpoch(),expected,'ERP_PRIVATE_EPOCH_UNPROVEN');
  }
  async function publish(from,to) {
    const target=to===candidate?greenHttp:blueHttp;
    assert.equal(await host.probe(structuredClone(target.slot)),true,'ERP_PRIVATE_PROBE_FAILED');
    await checkEpoch(from);
    try { await host.compareAndSwap({...from},{...to}); }
    catch (error) {
      if (error.code!=='PRIVATE_ACK_LOST') throw error;
    }
    await checkEpoch(to);
  }
  let current=initial;
  const handoffs=[];
  async function transfer(next,to,predecessor) {
    await checkEpoch(current);
    await publish(current,to);
    current=to;
    worker=await start(next,predecessor);
    await checkEpoch(current);
    handoffs.push({runtimeId:next.scope.runtimeId,predecessor});
  }
  function businessCheck() {
    const expected=current;
    const expectedWorker=worker;
    const running=active.has(worker);
    return async expectedPhase=>{
      assert.equal(phase,expectedPhase);
      assert.equal(current,expected);
      assert.equal(worker,expectedWorker);
      assert.equal(active.has(worker),running);
      assert.ok(running || (expected===returned && phase==='ONLINE_ROLLBACK_PUBLISHING'));
      await host.verifyBusiness?.({...expected},expectedWorker.slot.runtimeId,running);
      assert.deepEqual(await host.readEpoch(),expected,'ERP_PRIVATE_EPOCH_UNPROVEN');
      return revalidate();
    };
  }
  let pendingReturn;
  const controller={
    revalidate(pin) {
      assert.equal(pin.phase,phase);
      return revalidate();
    },
    async verifyDualWrites(binding) {
      await checkEpoch(initial);
      return host.verifyDualWrites?.(binding);
    },
    async observeWrite(id) {
      await checkEpoch(current);
      const process=current===candidate?greenHttp:blueHttp;
      return host.observeWrite(structuredClone(process.slot),id,businessCheck());
    },
    async drainReturned() {
      await checkEpoch(returned);
      await drain(worker);
    },
    async drain(commit) {
      assert.equal(commit,candidateCommit);
      await checkEpoch(candidate);
      pendingReturn=await drain(worker);
    },
    async publishPrivateCode(from,to) {
      assert.deepEqual([from,to],[candidateCommit,servingCommit]);
      assert.ok(pendingReturn);
      await transfer(returnJobs,returned,pendingReturn);
      await drain(greenHttp);
    },
  };
  const runner=openPrivateExpansion({...input,owner,controller});
  assert.ok(runner.candidateWorkers,'ERP_PRIVATE_HANDOFF_REVIEW_REQUIRED');
  await checkEpoch(initial);
  const blueHttp=await start(blue);
  let worker=await start(jobs);
  assert.equal(await host.probe(structuredClone(blueHttp.slot)),true,'ERP_PRIVATE_PROBE_FAILED');
  const retained=[];
  for (const grant of fleet.retained) {
    const reader=await start(grant);
    assert.equal(await host.probe(structuredClone(reader.slot)),true,'ERP_PRIVATE_READER_UNAVAILABLE');
    retained.push(reader);
  }
  const expansion=await runner.expand();
  if (runner.backfill) {
    for (let batch=0; ; batch++) {
      assert.ok(batch<1000,'ERP_BACKFILL_RECONCILIATION_REQUIRED');
      if ((await runner.backfill()).complete) break;
    }
  }
  await transition('ONLINE_ACCEPTING');
  const greenHttp=await start(green);
  for (const process of [blueHttp,greenHttp,...retained]) {
    assert.equal(await host.probe(structuredClone(process.slot)),true,'ERP_PRIVATE_PROBE_FAILED');
  }
  await transition('ONLINE_READY');
  await transition('ONLINE_PUBLISHING');
  await checkEpoch(initial);
  await transfer(greenJobs,candidate,await drain(worker));
  await transition('ONLINE_SERVING');
  await checkEpoch(candidate);
  const receipt=structuredClone(await host.acknowledge(structuredClone(greenHttp.slot),businessCheck()));
  await checkEpoch(candidate);
  await transition('ONLINE_ROLLBACK_PUBLISHING');
  const rollback=await verifyRetainedExpansionReturn(fleet.report,receipt,
    (commit,id)=>fleet.observe(commit,id,businessCheck()),runner.rollback);
  for (const reader of retained) await drain(reader);
  await drain(blueHttp);
  await checkEpoch(returned);
  return {expansion,rollback,handoffs,productionAdmission:false};
}
