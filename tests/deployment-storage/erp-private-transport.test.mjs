import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkpointCanonicalBytes,checkpointSha as sha} from '../../deploy/scripts/online-checkpoint-finalization.mjs';
import {verifyPrivateClosure} from '../../deploy/scripts/erp-private-transport.mjs';

const encode=value=>Buffer.concat([checkpointCanonicalBytes(value),Buffer.from('\n')]);
test('only the exact terminal worker bytes backed by the bound work claim can transfer ownership',()=>{
  const runtimeId=sha('id'),image='sha256:'+sha('blue'),manifestSha256=sha('manifest');
  const gate={device:'1',inode:'2',ownerUid:1000};
  const scope={runtimeId,image,manifestSha256,gate,purpose:'jobs',role:'control',
    database:{name:'qa_application_native_'+'a'.repeat(32),systemIdentifier:'123'}};
  const grant={scope,generation:1,sha256:sha(encode(scope))};
  const argv=['/usr/local/bin/node','/app/dist/privateRuntimeEntry.js','jobs','1','first'];
  const namespace='sabalan-rt-'+sha(runtimeId).slice(0,48);
  const active={format:'sabalan-runtime-native/v1',phase:'ACTIVE',role:'control',namespace,
    initialDatabase:{name:scope.database.name,oid:'45'},clusterIdentifier:'123',commandSha256:sha(encode(argv)),
    onlineScope:{scope,sha256:grant.sha256}};
  const terminal=encode({...active,phase:'QUIESCENT',nativeStatus:0,stoppedBySignal:false,
    nativeReaped:true,databaseQuiet:true,activeClaimSha256:sha(encode(active))});
  const provision=encode({format:'sabalan-runtime-namespace/v1',scope:{runtimeId,image,gate,
    registrySha256:manifestSha256,generation:1,postgresApplicationName:namespace}});
  const claim=encode({format:'sabalan-runtime-claim/v2',scopeSha256:sha(provision),
    native:{scopeSha256:grant.sha256,claimSha256:sha(encode(active))}});
  const state=encode({format:'sabalan-runtime-boundary/v1',phase:'QUIESCENT',claimSha256:sha(claim)});
  const verify=change=>verifyPrivateClosure({grant,argv,databaseOid:'45',active:encode(active),
    terminal,worker:terminal,provision,claim,state,...change});
  assert.deepEqual(verify({}),terminal);
  for (const change of [{worker:encode(active)},{databaseOid:'46'},{argv:argv.slice(0,-1)},
    {state:encode({...JSON.parse(state),phase:'ACTIVE'})},{claim:provision},
    {terminal:encode({...JSON.parse(terminal),nativeStatus:1})}]) assert.throws(()=>verify(change));
});

test('private transport refuses replacement images, shared namespaces and exposed ports before launch',async()=>{
  const {verifyPrivateContainer}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const id=sha('container'),network=sha('network'),image='sha256:'+sha('image');
  const scope={image,coordinationDirectory:'/shared',database:{name:'qa_application_native_'+'a'.repeat(32)}};
  const pin={id,network,coordination:'/private/shared',scope};
  const container={Id:id,Image:image,State:{Running:true,Paused:false,Restarting:false},
    Config:{Labels:{'sabalan.private-handoff':'test'},Env:['NODE_ENV=test',
      'DATABASE_URL=postgres://db/'+scope.database.name+'?connection_limit=2&pool_timeout=10']},
    HostConfig:{Privileged:false,PidMode:'',NetworkMode:'private',PortBindings:{}},
    NetworkSettings:{Networks:{private:{NetworkID:network}},Ports:{}},
    Mounts:[{Destination:'/shared',Source:pin.coordination,RW:true}]};
  const link={Id:network,Internal:true};
  verifyPrivateContainer(pin,container,link);
  for (const change of [{Id:sha('other')},{Image:sha('wrong')},{Mounts:[]},
    {HostConfig:{...container.HostConfig,NetworkMode:'host'}},
    {NetworkSettings:{...container.NetworkSettings,Ports:{'3001/tcp':[{}]}}}]) {
    assert.throws(()=>verifyPrivateContainer(pin,{...container,...change},link));
  }
  assert.throws(()=>verifyPrivateContainer(pin,container,{...link,Internal:false}));
});

test('ownership lost during successor inspection prevents launch and custody changes',async()=>{
  const {spawnPinnedRuntime}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const monitor=new AbortController(),custody=new Map();
  let launched=false;
  const grant={scope:{runtimeId:sha('greenJobs'),role:'control'}};
  const pinned=async()=>{monitor.abort();return sha('container');};
  await assert.rejects(spawnPinnedRuntime({ownership:monitor.signal,custody,pinned,grant,argv:[]},
    ()=>{launched=true;}),{name:'AbortError'});
  assert.equal(launched,false);
  assert.equal(custody.size,0);
});

test('native run rejects duplicate container custody before contacting the engine',async()=>{
  const {runNativePrivateExpansion}=await import('../../deploy/scripts/erp-private-transport.mjs');
  await assert.rejects(runNativePrivateExpansion({containers:Object.fromEntries(
    ['blue','jobs','green','greenJobs','returnJobs'].map(key=>[key,sha('same')]))}),
    /ERP_PRIVATE_DISTINCT_CONTAINERS_REQUIRED/);
});

test('ownership lost opening a selector leaves a torn claim that blocks further writes',async t=>{
  const {openPrivateSelector}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const {default:fs}=await import('node:fs/promises');
  const path=await import('node:path');
  const os=await import('node:os');
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'private-selector-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const monitor=new AbortController();
  const pins={blue:sha('blue'),green:sha('green'),reviewSha256:sha('review'),checkpointSha256:sha('checkpoint')};
  const selector=await openPrivateSelector(root,{...pins,ownership:monitor.signal},true);
  const open=fs.open;
  const claim=path.join(root,'epoch-2.json');
  t.mock.method(fs,'open',async(file,...args)=>{
    const handle=await open(file,...args);
    if (file===claim) monitor.abort();
    return handle;
  });
  const first=await selector.readEpoch();
  await assert.rejects(selector.compareAndSwap(first,{version:2,runtimeId:pins.green}),{name:'AbortError'});
  assert.equal((await fs.stat(claim)).size,0);
  await assert.rejects(openPrivateSelector(root,pins));
});

test('private selector persists exactly two ordered publications across process restarts', async t=>{
  const {openPrivateSelector}=await import('../../deploy/scripts/erp-private-transport.mjs');
  const fs=await import('node:fs/promises');
  const path=await import('node:path');
  const os=await import('node:os');
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'private-selector-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const pins={blue:sha('blue'),green:sha('green'),reviewSha256:sha('review'),checkpointSha256:sha('checkpoint')};
  const first={version:1,runtimeId:pins.blue}, second={version:2,runtimeId:pins.green};
  const last={version:3,runtimeId:pins.blue};
  const selector=await openPrivateSelector(root,pins,true);
  const monitor=new AbortController();
  const guarded=await openPrivateSelector(root,{...pins,ownership:monitor.signal});
  const pending=guarded.compareAndSwap(first,second);
  monitor.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.deepEqual(await selector.readEpoch(),first);
  await assert.rejects(selector.compareAndSwap(first,last));
  const results=await Promise.allSettled([selector.compareAndSwap(first,second),selector.compareAndSwap(first,second)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const reopened=await openPrivateSelector(root,pins);
  assert.deepEqual(await reopened.readEpoch(),second);
  await assert.rejects(openPrivateSelector(root,{...pins,reviewSha256:sha('other')}));
  await reopened.compareAndSwap(second,last);
  assert.deepEqual(await selector.readEpoch(),last);
  await assert.rejects(openPrivateSelector(root,pins,true));
});
