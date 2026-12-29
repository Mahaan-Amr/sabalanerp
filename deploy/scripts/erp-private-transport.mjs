import {erpQaActor} from './erp-edge-qa-runtime.mjs';
import {plan} from './erp-data-qualification.mjs';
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

function verifyProvision(grant,provision) {
  const {runtimeId,image,manifestSha256,gate:{device,inode,ownerUid}}=grant.scope;
  assert.deepEqual(parse(provision),{format:'sabalan-runtime-namespace/v1',scope:{runtimeId,image,
    registrySha256:manifestSha256,generation:grant.generation,postgresApplicationName:'sabalan-rt-'+sha(runtimeId).slice(0,48),
    gate:{device,inode,ownerUid}}});
}

export function verifyPrivateClosure(evidence) {
  const {grant,active,terminal,worker,provision,claim,state}=evidence;
  const record=verifyActive(evidence);
  const {purpose}=grant.scope;
  const activeClaimSha256=sha(active);
  assert.deepEqual(terminal,encode({...record,phase:'QUIESCENT',nativeStatus:0,
    stoppedBySignal:false,nativeReaped:true,databaseQuiet:true,activeClaimSha256}));
  if (purpose==='jobs') assert.deepEqual(worker,terminal);
  verifyProvision(grant,provision);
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

const pdfRoot='/app/storage/contracts';
export function verifyPrivateContainer({id,network,coordination,scope,contractStorage},container,link) {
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
  if (scope.purpose==='http') {
    const mounts=Mounts.filter(item=>item.Destination===pdfRoot || item.Destination.startsWith(pdfRoot+'/'));
    assert.ok(contractStorage?.directory==='/srv/sabalanerp-qa/private-contracts/'+scope.database.name &&
      mounts.length===1 && mounts[0].Destination===pdfRoot && mounts[0].Type==='bind' &&
      mounts[0].RW===true && mounts[0].Source===contractStorage.directory,'ERP_PRIVATE_STORAGE_BIND_REQUIRED');
  }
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

// Only the exact controller host created below can resolve this binding.
const fleets=new WeakMap();
export function privateExpansionFleetFor(host) {
  const fleet=fleets.get(host);
  assert.ok(fleet,'ERP_PRIVATE_FLEET_CUSTODY_REQUIRED');
  return fleet;
}

async function mountedGrant(container,grant) {
  const file=grant.scope.runtimeId+'.json';
  const root='/run/sabalan-online';
  const mounts=container.Mounts.filter(m=>m.Destination===root || m.Destination===root+'/'+file);
  assert.ok(mounts.length===1 && mounts[0].Type==='bind' && mounts[0].RW===false,
    'ERP_PRIVATE_READONLY_GRANT_REQUIRED');
  const mount=mounts[0];
  const raw=await evidenceFile(mount.Destination===root ? path.join(mount.Source,file) : mount.Source);
  assert.ok(raw.equals(encode(grant.scope)) && sha(raw)===grant.sha256,'ERP_PRIVATE_GRANT_CHANGED');
  return {scope:parse(raw),generation:grant.generation,sha256:sha(raw)};
}

// Only the fixed controller can supply argv. The original host keeps the Map
// and child handles on all exits, including uncertain Docker transport loss.
// publication: {envFile,publicationSha256}. Each retained row carries
// {buildId,container,grant}. Even an explicit [] must match the mounted head.
export async function runNativePrivateExpansion({host,selectorDirectory,containers,network,coordination,custody,postgres,business,publication,retained,...input}) {
  const keys=['blue','jobs','green','greenJobs','returnJobs'];
  assert.ok(Array.isArray(retained) && retained.length<=255,'ERP_PRIVATE_EXPLICIT_INVENTORY_REQUIRED');
  assert.ok(publication && typeof publication.envFile==='string','ERP_PRIVATE_PUBLICATION_REQUIRED');
  retained=structuredClone(retained);
  const ids=[...keys.map(key=>containers[key]),...retained.map(row=>row.container)];
  assert.equal(new Set(ids).size,ids.length,'ERP_PRIVATE_DISTINCT_CONTAINERS_REQUIRED');
  for (const id of [...ids,network]) assert.match(id,/^[a-f0-9]{64}$/);
  assert.ok(business?.providerCustody instanceof Map && business.providerCustody!==custody &&
    business.providerCustody.size===0 && business.credentials,'ERP_PRIVATE_BUSINESS_REQUIRED');
  assert.ok(process.platform==='linux' && custody instanceof Map && custody.size===0);
  input.grants=structuredClone(input.grants);
  const owner=structuredClone(input.owner);
  const contractStorage=structuredClone(business.contractStorage);
  assert.equal(path.resolve(coordination),coordination);
  assert.equal(await fs.realpath(coordination),coordination);
  const db=privatePostgresTransactions(owner,postgres);
  const databaseOid=owner.databaseOid;
  assert.equal(typeof host.probe,'function');
  const grants=[...keys.map(key=>input.grants[key]),...retained.map(row=>row.grant)];
  const pins=new Map(grants.map((grant,i)=>{
    const {scope}=grant;
    assert.match(scope.runtimeId,/^[a-f0-9]{64}$/);
    assert.equal(scope.purpose,i>=keys.length || ['blue','green'].includes(keys[i])?'http':'jobs');
    return [scope.runtimeId,{scope,grant,id:ids[i],network,coordination,contractStorage}];
  }));
  assert.equal(pins.size,ids.length);
  const {bindPrivatePublication}=await import('./erp-private-publication.mjs');
  const checkPublication=await bindPrivatePublication(input.repository,structuredClone(publication),
    input.grants.blue,retained,readEngine);
  for (const {scope} of pins.values()) {
    assert.match(scope.image,/^sha256:[a-f0-9]{64}$/);
    const [image]=await readEngine('image','inspect',scope.image);
    assert.equal(image.Id,scope.image);
    assert.equal(image.Config.Labels['io.sabalan.performance.source-commit'],scope.sourceCommit,
      'ERP_PRIVATE_IMAGE_SOURCE_CHANGED');
  }
  async function inspect(pin) {
    const [container]=await readEngine('container','inspect',pin.id);
    const [link]=await readEngine('network','inspect',network);
    verifyPrivateContainer(pin,container,link);
    if (pin.scope.purpose==='http') {
      const {directory,device,inode}=contractStorage;
      assert.equal(await fs.realpath(directory),directory);
      const stat=await fs.lstat(directory,{bigint:true});
      assert.ok(stat.isDirectory() && String(stat.dev)===device && String(stat.ino)===inode &&
        !(stat.mode&0o007n),'ERP_PRIVATE_STORAGE_CHANGED');
      const mounted=await readEngine('exec',pin.id,'/usr/local/bin/node','-e',
        "const fs=require('node:fs'),path=process.argv[1],s=fs.lstatSync(path,{bigint:true});"+
        "if(process.cwd()!=='/app'||!s.isDirectory()||fs.realpathSync(path)!==path) process.exit(1);"+
        "console.log(JSON.stringify({device:String(s.dev),inode:String(s.ino)}))",pdfRoot);
      assert.deepEqual(mounted,{device,inode},'ERP_PRIVATE_STORAGE_CHANGED');
    }
    assert.ok(typeof container.State.StartedAt==='string' && Number.isFinite(Date.parse(container.State.StartedAt)));
    return container.State.StartedAt;
  }
  for (const pin of pins.values()) pin.birth=await inspect(pin);
  assert.ok((await fs.readdir(contractStorage.directory)).length===0,'ERP_PRIVATE_STORAGE_NOT_EMPTY');
  async function pinned(runtimeId) {
    const pin=pins.get(runtimeId);
    assert.equal(await inspect(pin),pin.birth,'ERP_PRIVATE_CONTAINER_RESTARTED');
    return pin.id;
  }
  const native=id=>evidenceFile(path.join(coordination,'online','native',id,'deployment-runtime-native.json'));
  const ready=new Map();
  const owned=new Map();
  async function readInventory() {
    await checkPublication();
    // Sample all peers, not just the caller's proposed container list.
    const [link]=await readEngine('network','inspect',network);
    assert.deepEqual(Object.keys(link.Containers).sort(),[...ids].sort(),'ERP_PRIVATE_NETWORK_CHANGED');
    const actual=await readEngine('container','inspect',...ids);
    assert.equal(actual.length,ids.length);
    const observed=[];
    for (const container of actual) {
      const pin=pins.get(grants[observed.length].scope.runtimeId);
      verifyPrivateContainer(pin,container,link);
      assert.equal(container.State.StartedAt,pin.birth,'ERP_PRIVATE_CONTAINER_RESTARTED');
      observed.push(await mountedGrant(container,pin.grant));
    }
    const directory=path.join(coordination,'online','native');
    assert.equal(await fs.realpath(directory),directory);
    const entries=(await fs.readdir(directory)).sort();
    assert.deepEqual(entries,[...pins.keys()].sort(),'ERP_PRIVATE_NATIVE_INVENTORY_CHANGED');
    const work=path.join(coordination,'online','work');
    assert.deepEqual((await fs.readdir(work)).sort(),entries,'ERP_PRIVATE_WORK_INVENTORY_CHANGED');
    for (const id of entries) {
      verifyProvision(pins.get(id).grant,await evidenceFile(path.join(work,id,'scope.json')));
      const record=owned.get(id);
      if (!record) {
        const slot=path.join(directory,id);
        assert.equal(await fs.realpath(slot),slot);
        assert.deepEqual(await fs.readdir(slot),['deployment-runtime-control.lock'],'ERP_PRIVATE_RUNTIME_ALREADY_USED');
        assert.deepEqual(await fs.readdir(path.join(work,id)),['scope.json'],'ERP_PRIVATE_WORK_ALREADY_USED');
        continue;
      }
      assert.ok(custody.get(id)?.child===record.child && (record.terminal??record.active).equals(await native(id)),
        'ERP_PRIVATE_RUNTIME_CHANGED');
      if (!record.terminal) assert.ok(record.child.exitCode===null && record.child.signalCode===null);
    }
    return {grants:Object.fromEntries(keys.map((key,i)=>[key,observed[i]])),retained:observed.slice(keys.length)};
  }
  await readInventory();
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
      const record={child,argv:argv.slice(4),grant,databaseOid};
      owned.set(runtimeId,record);
      custody.set(runtimeId,{...record,grant:structuredClone(grant)});
      return child;
    },
    async verifyActive({scope:{runtimeId,purpose}},child,slot) {
      const record=owned.get(runtimeId);
      assert.ok(record.child===child);
      record.active=await native(runtimeId);
      verifyActive(record);
      custody.get(runtimeId).active=Buffer.from(record.active);
      if (purpose==='http') ready.set(runtimeId,slot);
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
      const record=owned.get(runtimeId);
      assert.ok(record.child===child && child.exitCode===0 && child.signalCode===null);
      await pinned(runtimeId);
      const work=path.join(coordination,'online','work',runtimeId);
      assert.deepEqual((await fs.readdir(work)).sort(),['claim.json','scope.json','state.json']);
      const evidence={...record,terminal:await native(runtimeId),
        worker:purpose==='jobs'?await evidenceFile(path.join(coordination,'deployment-online-worker-native.json')):null,
        provision:await evidenceFile(path.join(work,'scope.json')),claim:await evidenceFile(path.join(work,'claim.json')),
        state:await evidenceFile(path.join(work,'state.json'))};
      record.terminal=verifyPrivateClosure(evidence);
      custody.get(runtimeId).terminal=Buffer.from(record.terminal);
      return record.terminal;
    },
  };
  const {blue,green}=input.grants;
  assert.ok(!selectorDirectory.startsWith(coordination+path.sep) && selectorDirectory!==coordination);
  Object.assign(transport,await openPrivateSelector(selectorDirectory,{
    blue:blue.scope.runtimeId,green:green.scope.runtimeId,
    checkpointSha256:owner.checkpointSha256,reviewSha256:input.reviewSha256,
  }));
  for (const method of ['revalidate','transition']) {
    transport[method]=host[method].bind(host);
  }
  const {repository,servingCommit,candidateCommit,reviewFile,reviewSha256}=input;
  const proposal=plan(repository,servingCommit,candidateCommit,reviewFile,reviewSha256);
  assert.ok(proposal.candidateWorkers,'ERP_PRIVATE_HANDOFF_REVIEW_REQUIRED');
  const {createPrivateBusiness}=await import('./erp-private-business.mjs');
  const {startPrivateProviders}=await import('./erp-private-provider.mjs');
  transport.verifyBusiness=async ({version,runtimeId},jobsId,running)=>{
    await pinned(runtimeId);
    const record=owned.get(runtimeId);
    assert.ok(record.active.equals(await native(runtimeId)));
    const {child}=record;
    assert.ok(child.exitCode===null && child.signalCode===null && !child.stdin.destroyed && !child.stdout.destroyed);
    assert.equal(jobsId,(version===2?input.grants.greenJobs:input.grants.returnJobs).scope.runtimeId);
    const jobs=owned.get(jobsId);
    await pinned(jobsId);
    const workerEvidence=await native(jobsId);
    if (!running) {
      assert.ok(version===3 && jobs.terminal.equals(workerEvidence));
    } else {
      assert.ok(jobs.active.equals(workerEvidence) && jobs.child.exitCode===null &&
        jobs.child.signalCode===null && !jobs.child.stdin.destroyed && !jobs.child.stdout.destroyed);
    }
    assert.deepEqual(workerEvidence,await evidenceFile(path.join(coordination,'deployment-online-worker-native.json')));
  };
  const activeRequest=createPrivateRequest({credentials:business.credentials,ready,execute:execFile,async check({runtimeId},revalidate) {
    assert.ok(runtimeId===green.scope.runtimeId || runtimeId===blue.scope.runtimeId);
    const version=runtimeId===green.scope.runtimeId?2:3;
    assert.deepEqual(await transport.readEpoch(),{version,runtimeId});
    await revalidate();
    return pins.get(runtimeId).id;
  }});
  let contractFile;
  async function request(slot,message,revalidate) {
    const response=await activeRequest(slot,message,revalidate);
    if (message.method==='GET' && message.path.startsWith('/files/contracts/')) {
      if (contractFile===undefined) {
        assert.equal(slot.runtimeId,green.scope.runtimeId);
        contractFile=message.path;
      }
      assert.equal(message.path,contractFile);
    }
    return response;
  }
  const retainedRequests=new Map();
  for (const {grant:{scope:{runtimeId}}} of retained) {
    // Keep an independent authenticated session for each physical reader.
    retainedRequests.set(runtimeId,createPrivateRequest({credentials:business.credentials,ready,execute:execFile,
      async check(slot,revalidate) {
        assert.equal(slot.runtimeId,runtimeId);
        await revalidate();
        const record=owned.get(runtimeId);
        assert.ok(record && !record.terminal && record.active.equals(await native(runtimeId)));
        return pinned(runtimeId);
      }}));
  }
  const provider=await startPrivateProviders({containers:Object.fromEntries(keys.map((k,i)=>[k,ids[i]])),
    custody:business.providerCustody});
  const {acknowledge,observeWrite}=createPrivateBusiness({request,fixture:business.fixture,provider,
    owner,postgres,servingCommit,candidateCommit,expansion:proposal.expansion});
  const controllerHost=Object.freeze({...transport,acknowledge,observeWrite});
  fleets.set(controllerHost,Object.freeze({readInventory,async observeRetained(runtimeId,id,check) {
    const slot=ready.get(runtimeId);
    const send=retainedRequests.get(runtimeId);
    assert.ok(send && slot && contractFile,'ERP_PRIVATE_READER_UNAVAILABLE');
    const revalidate=()=>check('ONLINE_ROLLBACK_PUBLISHING');
    return readRetainedContract(slot,id,contractFile,
      path=>send(slot,{method:'GET',path},revalidate),provider);
  }}));
  try {
    const result=await runPrivateExpansion({...input,owner,db,host:controllerHost});
    await provider.close();
    return result;
  } finally {
    fleets.delete(controllerHost);
  }
}

// Project only fields shared with the original business receipt. The old
// reader need not expose the new column. No value comes from Green's result.
async function readRetainedContract(slot,id,file,get,provider) {
  assert.match(id,/^[a-z0-9_-]{1,128}$/);
  const resource='/api/sales/contracts/'+id;
  async function json(path) {
    const response=await get(path);
    assert.equal(response.status,200);
    const result=JSON.parse(response.body);
    assert.ok(result.success===true && result.data);
    return result.data;
  }
  const sale=await json(resource);
  assert.equal(sale.id,id);
  const shared={id:sale.id,number:sale.contractNumber,status:sale.status,customerId:sale.customerId,
    title:sale.title,notes:sale.notes,amount:Number(sale.totalAmount),actor:sale.createdBy};
  const pdf=await get(file);
  assert.equal(pdf.status,200);
  const row=await json(resource+'/cancellation-notice');
  assert.ok(Array.isArray(row.attempts) && row.attempts.length===1);
  const [{id:attemptId,status,sequence,phoneNumber,providerMessageId}]=row.attempts;
  const notice={id:row.id,contractId:row.contractId,attemptCount:row.attemptCount,status:row.status,
    attempts:[{id:attemptId,status,sequence,phoneNumber,providerMessageId}]};
  const receipts=await provider.read();
  assert.equal(receipts.length,1,'ERP_PRIVATE_EFFECT_COUNT');
  return {id:sale.id,commit:slot.commit,dataSha256:sha(checkpointCanonicalBytes({shared,notice,receipt:receipts[0]})),
    fileSha256:sha(pdf.body),jobId:notice.id,effects:receipts.length};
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

// Runs inside the pinned HTTP container. Only the fixed program travels in
// argv. Use a fresh direct socket (no proxy, redirect handling or retry).
async function loopback() {
  const {request}=require('node:http');
  let frame='';
  for await (const chunk of process.stdin) frame+=chunk;
  const {port,path,method,headers,body}=JSON.parse(frame);
  const bytes=Buffer.from(body,'base64');
  if (method==='POST') headers['content-length']=String(bytes.length);
  const outgoing=request({host:'127.0.0.1',port,path,method,headers,agent:false,
    signal:AbortSignal.timeout(15000)},async response=>{
    const chunks=[];
    let size=0;
    for await (const chunk of response) {
      size+=chunk.length;
      if (size>8388608) process.exit(1);
      chunks.push(chunk);
    }
    if (!response.complete) process.exit(1);
    process.stdout.write(JSON.stringify({status:response.statusCode,
      cookies:response.headers['set-cookie'],body:Buffer.concat(chunks).toString('base64')}));
  });
  outgoing.on('error',()=>process.exit(1));
  outgoing.end(bytes);
}

function businessMessage({method,path,body,headers={}}) {
  assert.ok(typeof path==='string' && !/[\r\n]/.test(path));
  if (method==='GET') {
    assert.ok(/^\/api\/sales\/contracts\/[a-z0-9_-]{1,128}(?:\/(?:pdf|cancellation-notice))?$/.test(path) ||
      /^\/files\/contracts\/sales_contract_\d{1,20}_\d{1,20}\.pdf$/.test(path));
    assert.ok(body===undefined && !Object.keys(headers).length);
    return {method,path};
  }
  assert.ok(method==='POST' && Buffer.isBuffer(body) && body.length<=1048576);
  assert.ok(path==='/api/sales/contracts' || /^\/api\/sales\/contracts\/[a-z0-9_-]{1,128}\/cancel$/.test(path) ||
    /^\/api\/sales\/contract-edit-sessions\/road-qa-[a-f0-9-]{36}\/acquire$/.test(path));
  const allowed={'content-type':'application/json'};
  if (path==='/api/sales/contracts') {
    for (const name of ['x-contract-lease-token','x-contract-draft-id','x-contract-browser-session-id']) {
      assert.ok(typeof headers[name]==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(headers[name]));
      allowed[name]=headers[name];
    }
    allowed['x-contract-base-revision']='0';
  }
  assert.deepEqual(headers,allowed);
  return {method,path,headers:allowed,body:Buffer.from(body)};
}

export function createPrivateRequest({credentials,ready,check,execute}) {
  const password=credentials?.password;
  assert.ok(typeof password==='string' && password.length>0 && password.length<=512,'ERP_PRIVATE_PASSWORD_REQUIRED');
  async function send(slot,revalidate,{method,path,headers,body}) {
    const id=await check(slot,revalidate);
    assert.match(id,/^[a-f0-9]{64}$/);
    const frame=JSON.stringify({port:slot.address.port,method,path,headers,body:body?.toString('base64')??''});
    let raw;
    try {
      raw=await new Promise((resolve,reject)=>{
        const child=execute(engine,[...flags,'exec','-i',id,'/usr/local/bin/node','-e',
          '('+loopback.toString()+')().catch(()=>process.exit(1))'],
          {...options,timeout:20000,maxBuffer:12*1024*1024},(error,result)=>error?reject(error):resolve(result));
        child.stdin.on('error',reject);
        child.stdin.end(frame);
      });
    } finally { assert.ok(await check(slot,revalidate)===id); }
    const result=JSON.parse(raw);
    assert.ok(Number.isInteger(result.status) && result.status>=200 && result.status<300);
    const bodyBytes=Buffer.from(result.body,'base64');
    assert.ok(bodyBytes.length<=8388608 && bodyBytes.toString('base64')===result.body);
    return {...result,body:bodyBytes};
  }
  async function login(slot,revalidate) {
    const {status,cookies,body}=await send(slot,revalidate,{method:'POST',path:'/api/auth/login',
      headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({
        identifier:'road-native',expectedUserId:erpQaActor,password}))});
    const result=JSON.parse(body);
    const matches=cookies.filter(value=>value.startsWith('sabalan_session='));
    assert.ok(status===200 && result.success===true && result.data.user.id===erpQaActor &&
      result.data.mustChangePassword===false && typeof result.session.id==='string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(result.session.id) && matches.length===1 &&
      /^sabalan_session=[a-zA-Z0-9_-]{43};/.test(matches[0]) && matches[0].includes('; HttpOnly'));
    return {cookie:matches[0].split(';')[0],'x-sabalan-expected-user':erpQaActor,
      'x-sabalan-expected-session':result.session.id};
  }
  let session;
  return async function request(target,message,revalidate) {
    try {
      const slot=structuredClone(target);
      assert.deepEqual(slot,ready.get(slot.runtimeId));
      const {address,family,port}=slot.address;
      assert.ok(address==='127.0.0.1' && family==='IPv4' && Number.isInteger(port) && port>0 && port<=65535);
      const outbound=businessMessage(message);
      const auth=await (session??=login(slot,revalidate));
      const {status,body}=await send(slot,revalidate,{...outbound,headers:{...outbound.headers,...auth}});
      return {status,body};
    } catch { throw Error('ERP_PRIVATE_REQUEST_FAILED'); }
  };
}
