import {execFile,spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {privatePostgresTransactions} from './erp-private-postgres.mjs';
import {runPrivateExpansion} from './erp-private-controller.mjs';
import assert from 'node:assert/strict';
import {checkpointCanonicalBytes,checkpointSha as sha} from './online-checkpoint-finalization.mjs';

const encode=value=>Buffer.concat([checkpointCanonicalBytes(value),Buffer.from('\n')]);
function parse(raw) {
  const value=JSON.parse(raw);
  assert.deepEqual(raw,encode(value));
  return value;
}

function verifyActive({grant,argv,databaseOid,active}) {
  const {scope,sha256}=grant;
  const record=parse(active);
  assert.equal(record.format,'sabalan-runtime-native/v1');
  assert.equal(record.phase,'ACTIVE');
  assert.equal(record.role,scope.role);
  assert.equal(record.namespace,'sabalan-rt-'+sha(scope.runtimeId).slice(0,48));
  assert.equal(record.clusterIdentifier,scope.database.systemIdentifier);
  assert.deepEqual(record.initialDatabase,{name:scope.database.name,oid:databaseOid});
  assert.equal(record.commandSha256,sha(encode(argv)));
  assert.equal(record.onlineScope.sha256,sha256);
  assert.equal(sha(encode(scope)),sha256);
  assert.deepEqual(record.onlineScope.scope,scope);
  return record;
}

export function verifyPrivateClosure(evidence) {
  const {grant,active,terminal,worker,provision,claim,state}=evidence;
  const record=verifyActive(evidence);
  const {runtimeId,image,manifestSha256,purpose,gate:{device,inode,ownerUid}}=grant.scope;
  const activeClaimSha256=sha(active);
  assert.deepEqual(terminal,encode({...record,phase:'QUIESCENT',nativeStatus:0,
    stoppedBySignal:false,nativeReaped:true,databaseQuiet:true,activeClaimSha256}));
  if (purpose==='jobs') assert.deepEqual(worker,terminal);
  assert.deepEqual(parse(provision),{format:'sabalan-runtime-namespace/v1',scope:{runtimeId,image,
    registrySha256:manifestSha256,generation:grant.generation,postgresApplicationName:record.namespace,
    gate:{device,inode,ownerUid}}});
  const binding=parse(claim);
  assert.equal(binding.format,'sabalan-runtime-claim/v2');
  assert.equal(binding.scopeSha256,sha(provision));
  assert.deepEqual(binding.native,{scopeSha256:grant.sha256,claimSha256:activeClaimSha256});
  const work=parse(state);
  assert.equal(work.format,'sabalan-runtime-boundary/v1');
  assert.equal(work.claimSha256,sha(claim));
  assert.equal(work.phase,'QUIESCENT');
  return terminal;
}

export function verifyPrivateContainer({id,network,coordination,scope},container,link) {
  const {Config,HostConfig,State,NetworkSettings,Mounts}=container;
  assert.equal(container.Id,id);
  assert.equal(container.Image,scope.image);
  assert.ok(State.Running && !State.Paused && !State.Restarting);
  assert.equal(Config.Labels['sabalan.private-handoff'],'test');
  assert.ok(Config.Env.includes('NODE_ENV=test'));
  assert.match(scope.database.name,/^qa_application_(?:native|restored)_[a-f0-9]{32}$/);
  const urls=Config.Env.filter(entry=>entry.startsWith('DATABASE_URL='));
  assert.equal(urls.length,1);
  const url=URL.parse(urls[0].slice('DATABASE_URL='.length));
  assert.ok(url && url.pathname==='/'+scope.database.name &&
    ['pool_timeout','connection_limit'].every(key=>url.searchParams.getAll(key).length===1 &&
      /^[1-9]\d*$/.test(url.searchParams.get(key))));
  assert.equal(HostConfig.Privileged,false);
  assert.equal(HostConfig.PidMode,'');
  assert.ok(!['host','none'].includes(HostConfig.NetworkMode) && !HostConfig.NetworkMode.startsWith('container:'));
  assert.equal(Object.keys(HostConfig.PortBindings??{}).length,0);
  assert.ok(Object.values(NetworkSettings.Ports??{}).every(value=>value===null));
  assert.deepEqual(Object.values(NetworkSettings.Networks).map(item=>item.NetworkID),[network]);
  assert.equal(link.Id,network);
  assert.equal(link.Internal,true);
  const shared=Mounts.filter(item=>item.Destination===scope.coordinationDirectory ||
    item.Destination.startsWith(scope.coordinationDirectory+'/'));
  assert.ok(shared.length===1 && shared[0].Destination===scope.coordinationDirectory &&
    shared[0].Source===coordination && shared[0].RW===true);
}

const engine='/usr/bin/docker';
const flags=['--host=unix:///var/run/docker.sock'];
const options={env:{PATH:'/usr/bin:/bin'}};
async function readEngine(...args) {
  const {stdout}=await promisify(execFile)(engine,[...flags,...args],{...options,timeout:15000});
  return JSON.parse(stdout);
}

async function evidenceFile(file,flush=false) {
  assert.equal(await fs.realpath(file),file);
  const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await handle.stat({bigint:true});
    assert.ok(stat.isFile() && stat.nlink===1n && stat.size>0n && stat.size<=131072n);
    const raw=await handle.readFile();
    if (flush && process.platform!=='win32') await handle.sync();
    const after=await fs.lstat(file,{bigint:true});
    assert.ok(BigInt(raw.length)===stat.size &&
      ['dev','ino','size','mtimeNs','ctimeNs'].every(key=>stat[key]===after[key]));
    return raw;
  } finally {await handle.close();}
}

// Only the fixed controller can supply argv. The original host keeps the Map
// and child handles on all exits, including uncertain Docker transport loss.
export async function runNativePrivateExpansion({host,selectorDirectory,containers,network,coordination,custody,postgres,...input}) {
  const keys=['blue','jobs','green','greenJobs','returnJobs'];
  const ids=keys.map(key=>containers[key]);
  assert.equal(new Set(ids).size,keys.length,'ERP_PRIVATE_DISTINCT_CONTAINERS_REQUIRED');
  for (const id of [...ids,network]) assert.match(id,/^[a-f0-9]{64}$/);
  assert.ok(process.platform==='linux' && custody instanceof Map && custody.size===0);
  input.grants=structuredClone(input.grants);
  const owner=structuredClone(input.owner);
  assert.equal(path.resolve(coordination),coordination);
  assert.equal(await fs.realpath(coordination),coordination);
  const db=privatePostgresTransactions(owner,postgres);
  const databaseOid=owner.databaseOid;
  assert.equal(typeof host.probe,'function');
  const pins=new Map(keys.map((key,i)=>{
    const {scope}=input.grants[key];
    assert.match(scope.runtimeId,/^[a-f0-9]{64}$/);
    return [scope.runtimeId,{scope,id:ids[i],network,coordination}];
  }));
  async function inspect(pin) {
    const [container]=await readEngine('container','inspect',pin.id);
    const [link]=await readEngine('network','inspect',network);
    verifyPrivateContainer(pin,container,link);
    return container.State.StartedAt;
  }
  for (const pin of pins.values()) pin.birth=await inspect(pin);
  async function pinned(runtimeId) {
    const pin=pins.get(runtimeId);
    assert.equal(await inspect(pin),pin.birth,'ERP_PRIVATE_CONTAINER_RESTARTED');
    return pin.id;
  }
  const native=id=>evidenceFile(path.join(coordination,'online','native',id,'deployment-runtime-native.json'));
  const transport={
    async spawn(grant,argv) {
      const {scope:{runtimeId,sourceCommit,role,coordinationDirectory},sha256}=grant;
      assert.ok(!custody.has(runtimeId));
      const id=await pinned(runtimeId);
      const env={APP_COMMIT:sourceCommit,BACKEND_RUNTIME_ROLE:role,
        SMS_IR_ENVIRONMENT:'sandbox',HR_HIRING_SMS_ADAPTER:'memory',
        RECOVERY_COORDINATION_DIR:coordinationDirectory,BACKEND_ONLINE_SCOPE_SHA256:sha256,
        BACKEND_ONLINE_SCOPE_FILE:'/run/sabalan-online/'+runtimeId+'.json'};
      const args=Object.entries(env).flatMap(([name,value])=>['--env',name+'='+value]);
      const child=spawn(engine,[...flags,'exec','-i',...args,id,...argv],{...options,stdio:['pipe','pipe','inherit']});
      custody.set(runtimeId,{child,argv:argv.slice(4),grant,databaseOid});
      return child;
    },
    async verifyActive({scope:{runtimeId}},child) {
      const record=custody.get(runtimeId);
      assert.ok(record.child===child);
      record.active=await native(runtimeId);
      verifyActive(record);
    },
    async probe(slot) {
      const {runtimeId,address:{port}}=slot;
      const id=await pinned(runtimeId);
      const result=await readEngine('exec',id,'/usr/local/bin/node','-e',
        "fetch('http://127.0.0.1:'+process.argv[1]+'/api/ready',{redirect:'error',signal:AbortSignal.timeout(5000)})"+
        ".then(async r=>console.log(JSON.stringify(r.status===200?await r.json():null)))",String(port));
      return result?.ready===true && result.runtimeRole==='serving' && await host.probe(slot)===true;
    },
    async verifyQuiescence({scope:{runtimeId,purpose}},child) {
      const record=custody.get(runtimeId);
      assert.ok(record.child===child && child.exitCode===0 && child.signalCode===null);
      await pinned(runtimeId);
      const work=path.join(coordination,'online','work',runtimeId);
      assert.deepEqual((await fs.readdir(work)).sort(),['claim.json','scope.json','state.json']);
      const evidence={...record,terminal:await native(runtimeId),
        worker:purpose==='jobs'?await evidenceFile(path.join(coordination,'deployment-online-worker-native.json')):null,
        provision:await evidenceFile(path.join(work,'scope.json')),claim:await evidenceFile(path.join(work,'claim.json')),
        state:await evidenceFile(path.join(work,'state.json'))};
      record.terminal=verifyPrivateClosure(evidence);
      return record.terminal;
    },
  };
  const {blue,green}=input.grants;
  assert.ok(!selectorDirectory.startsWith(coordination+path.sep) && selectorDirectory!==coordination);
  Object.assign(transport,await openPrivateSelector(selectorDirectory,{
    blue:blue.scope.runtimeId,green:green.scope.runtimeId,
    checkpointSha256:owner.checkpointSha256,reviewSha256:input.reviewSha256,
  }));
  for (const method of ['revalidate','transition','acknowledge','observeWrite']) {
    transport[method]=host[method].bind(host);
  }
  return runPrivateExpansion({...input,owner,db,host:transport});
}

// An exclusive create claims each immutable generation. A torn claim stays
// visible and blocks both reading and advancing until independent review.
export async function openPrivateSelector(directory,{blue,green,checkpointSha256,reviewSha256},initialize=false) {
  const pins={blue,green,checkpointSha256,reviewSha256};
  for (const value of Object.values(pins)) assert.match(value,/^[a-f0-9]{64}$/);
  assert.notEqual(blue,green);
  const epochs=[blue,green,blue].map((runtimeId,i)=>({version:i+1,runtimeId}));
  const root=await fs.lstat(directory,{bigint:true});
  assert.ok(root.isDirectory() && await fs.realpath(directory)===directory);
  if (process.platform!=='win32') assert.ok(root.uid===BigInt(process.getuid()) && !(root.mode&0o077n));
  const filename=epoch=>path.join(directory,'epoch-'+epoch.version+'.json');
  const bytes=epoch=>encode({format:'erp-private-selector/v1',pins,epoch});
  async function checkRoot() {
    const current=await fs.lstat(directory,{bigint:true});
    assert.ok(current.dev===root.dev && current.ino===root.ino && current.mode===root.mode &&
      current.uid===root.uid && await fs.realpath(directory)===directory);
  }
  async function append(epoch) {
    await checkRoot();
    const file=await fs.open(filename(epoch),'wx',0o400);
    try { await file.writeFile(bytes(epoch)); await file.sync(); }
    finally { await file.close(); }
    await syncRoot();
  }
  async function syncRoot() {
    // Native transport is Linux-only. Windows supports protocol tests only.
    if (process.platform==='win32') return;
    const dir=await fs.open(directory,constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
  }
  async function readEpoch() {
    await checkRoot();
    const names=(await fs.readdir(directory)).sort();
    assert.ok(names.length>=1 && names.length<=epochs.length);
    const history=epochs.slice(0,names.length);
    assert.deepEqual(names,history.map(epoch=>path.basename(filename(epoch))));
    for (const epoch of history) {
      assert.deepEqual(await evidenceFile(filename(epoch),true),bytes(epoch));
    }
    await syncRoot();
    await checkRoot();
    assert.deepEqual((await fs.readdir(directory)).sort(),names);
    return {...history.at(-1)};
  }
  if (initialize) {
    assert.deepEqual(await fs.readdir(directory),[]);
    await append(epochs[0]);
  }
  await readEpoch();
  return {readEpoch,async compareAndSwap(from,to) {
    const current=await readEpoch();
    assert.deepEqual(from,current);
    const next=epochs[current.version];
    assert.ok(next);
    assert.deepEqual(to,next);
    await append(next);
    assert.deepEqual(await readEpoch(),next);
  }};
}
