import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {checkpointCanonicalBytes,checkpointSha} from './online-checkpoint-finalization.mjs';
import {assertPrivateCheckpoint,openPrivateExpansion} from './erp-private-expansion.mjs';

function validateGrants({blue,jobs,green},owner,servingCommit,candidateCommit) {
  const ids=new Set();
  for (const grant of [blue,jobs,green]) {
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
    assert.equal(scope.sourceCommit,grant===green?candidateCommit:servingCommit);
    assert.equal(scope.purpose,grant===jobs?'jobs':'http');
    assert.equal(scope.role,grant===jobs?'control':'serving');
    assert.ok(grant===jobs?scope.worker?.inode:scope.worker===null);
    for (const name of ['admission','gate','interlock','coordinationDirectory']) {
      assert.ok(scope[name]);
      assert.deepEqual(scope[name],blue.scope[name]);
    }
  }
  assert.equal(ids.size,3);
  assert.equal(green.scope.releaseId,owner.releaseId);
  assert.notEqual(blue.scope.releaseId,green.scope.releaseId);
  assert.notEqual(blue.scope.image,green.scope.image);
  for (const key of ['releaseId','image','manifestSha256']) assert.equal(jobs.scope[key],blue.scope[key]);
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
async function launch(host,grant) {
  const {runtimeId,image,purpose,sourceCommit}=grant.scope;
  const argv=['/usr/bin/python3','-I','-B','/app/scripts/online-runtime-owner.py',
    '/usr/local/bin/node','/app/dist/privateRuntimeEntry.js',purpose,String(grant.generation),'first'];
  const child=host.spawn(structuredClone(grant),argv);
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
  return {
    slot:{runtimeId,commit:sourceCommit,address},live,
    async drain() {
      live();
      child.stdin.end('DRAIN '+grant.sha256+'\n');
      assert.deepEqual((await next()).value,{...expected,event:'DRAINED'});
      assert.ok((await next()).done);
      assert.deepEqual(await bounded(Promise.race([failed,closed])),{code:0,signal:null});
      assert.equal(await host.verifyQuiescence(structuredClone(grant),child),true,'ERP_PRIVATE_DRAIN_UNPROVEN');
    },
  };
}

// Private capability only. The host supplies the original lease, independent
// readback, isolated image process transport and authenticated API scenario.
export async function runPrivateExpansion({host,grants:inputGrants,...input}) {
  const grants=structuredClone(inputGrants);
  const {blue,jobs,green}=grants;
  const {servingCommit,candidateCommit,reviewSha256}=input;
  const owner=structuredClone(input.owner);
  validateGrants(grants,owner,servingCommit,candidateCommit);
  let phase='ONLINE_EXPANDING';
  const pins={servingCommit,candidateCommit,reviewSha256,deploymentId:owner.deploymentId,
    releaseId:owner.releaseId,systemIdentifier:owner.systemIdentifier,checkpointSha256:owner.checkpointSha256};
  const active=new Set();
  async function revalidate() {
    const checkpoint=await host.revalidate({...pins,phase});
    assertPrivateCheckpoint(checkpoint,candidateCommit,owner);
    for (const process of active) process.live();
    return checkpoint;
  }
  async function transition(to) {
    await revalidate();
    await host.transition(phase,to);
    phase=to;
    await revalidate();
  }
  async function start(grant) {
    await revalidate();
    const process=await launch(host,grant);
    active.add(process);
    return process;
  }
  async function drain(process) {
    await revalidate();
    await process.drain();
    active.delete(process);
  }
  const initial={version:1,runtimeId:blue.scope.runtimeId};
  const candidate={version:2,runtimeId:green.scope.runtimeId};
  const returned={version:3,runtimeId:blue.scope.runtimeId};
  async function checkEpoch(expected) {
    await revalidate();
    assert.deepEqual(await host.readEpoch(),expected,'ERP_PRIVATE_EPOCH_UNPROVEN');
  }
  async function publish(from,to) {
    await checkEpoch(from);
    try { await host.compareAndSwap({...from},{...to}); }
    catch (error) {
      if (error.code!=='PRIVATE_ACK_LOST') throw error;
    }
    await checkEpoch(to);
  }
  let current=initial;
  const controller={
    revalidate(pin) {
      assert.equal(pin.phase,phase);
      return revalidate();
    },
    async observeWrite(id) {
      await checkEpoch(current);
      const process=current===candidate?greenHttp:blueHttp;
      return host.observeWrite(structuredClone(process.slot),id);
    },
    async drain(commit) {
      assert.equal(commit,candidateCommit);
      await checkEpoch(candidate);
      await drain(greenHttp);
    },
    async publishPrivateCode(from,to) {
      assert.deepEqual([from,to],[candidateCommit,servingCommit]);
      await publish(candidate,returned);
      current=returned;
    },
  };
  const runner=openPrivateExpansion({...input,owner,controller});
  await checkEpoch(initial);
  const blueHttp=await start(blue);
  const worker=await start(jobs);
  assert.equal(await host.probe(structuredClone(blueHttp.slot)),true,'ERP_PRIVATE_PROBE_FAILED');
  const expansion=await runner.expand();
  await transition('ONLINE_ACCEPTING');
  const greenHttp=await start(green);
  for (const process of [blueHttp,greenHttp]) {
    assert.equal(await host.probe(structuredClone(process.slot)),true,'ERP_PRIVATE_PROBE_FAILED');
  }
  await transition('ONLINE_READY');
  await transition('ONLINE_PUBLISHING');
  await publish(initial,candidate);
  current=candidate;
  await transition('ONLINE_SERVING');
  await checkEpoch(candidate);
  const receipt=structuredClone(await host.acknowledge(structuredClone(greenHttp.slot)));
  await checkEpoch(candidate);
  await transition('ONLINE_ROLLBACK_PUBLISHING');
  const rollback=await runner.rollback(receipt);
  await checkEpoch(returned);
  await drain(blueHttp);
  await drain(worker);
  return {expansion,rollback,productionAdmission:false};
}
