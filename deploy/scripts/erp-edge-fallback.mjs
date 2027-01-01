import {erpApiService} from './browser-release-routing.mjs';
import {edgeCheckpointCapacity} from '../../scripts/deployment-capacity.mjs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assertTerminalAcksIdle} from './erp-edge-retirement-channel.mjs';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {BrowserRoutingStore} from './browser-routing-store.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {assertErpLoginBuild,erpFrontendService,erpFrontendServices} from './erp-frontend-slots.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function inspectProtectedErpFallback(repository) {
  assertProtectedLock(repository);
  const root = path.join(repository,'.deploy-state/erp-blue-green');
  const adoptionFile = path.join(root,'adopted.json');
  if (!fs.lstatSync(adoptionFile,{throwIfNoEntry:false})) return null;
  const adoption = JSON.parse(readPinnedContent(adoptionFile,undefined,{privatePlan:true,maximum:4096}));
  assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
  const publication = await new BrowserRoutingStore({directory:path.join(root,'publications')}).readPublication();
  const detached = path.join(root,'protected-detach.json');
  if (fs.lstatSync(detached,{throwIfNoEntry:false})) {
    const recorded = JSON.parse(readPinnedContent(detached,undefined,{privatePlan:true,maximum:4096}));
    assert.equal(recorded.publicationSha256,publication.publicationSha256,'ERP_EDGE_DETACH_PUBLICATION_CHANGED');
    return null;
  }
  assert.ok(publication.registry.builds.every(build => build.retiredAt === null || Date.parse(build.supportUntil) <= Date.now()),
    'ERP_EDGE_PROTECTED_FALLBACK_HAS_SUPPORTED_BROWSERS');
  const entries = fs.readdirSync(path.join(root,'publications'));
  assert.ok(!entries.some(entry => entry.startsWith('.prepared-')),'ERP_EDGE_PREPARED_PUBLICATION_REQUIRES_INSPECTION');
  return {root,adoption,publication};
}

/** Normalize only unpublished preview-owned carriers before protected fallback. */
async function prepareFallbackCarriers(repository,envFile,sessionFile) {
  assertProtectedLock(repository);
  const {assertPrivatePreviewIngress,inspectPreviewCarrier,reconcilePreviewCarrier} = await import('./erp-preview-carriers.mjs');
  const {nativeIngress} = await import('./erp-edge-transition.mjs');
  const {protectedQaSelectorEnvironment,verifyProtectedErpTarget} = await import('./protected-erp-target.mjs');
  verifyProtectedErpTarget(repository,envFile,protectedQaSelectorEnvironment(process.env));
  const state = await inspectProtectedErpFallback(repository);
  assert.ok(state,'ERP_PREVIEW_FALLBACK_REQUIRED');
  const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock',...args],{
    encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe'],
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'},
  });
  const rawEnv = readPinnedContent(envFile,undefined,{maximum:1024**2}).toString();
  const reports = [...rawEnv.matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=([a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.ok(reports.length===1 && path.resolve(repository,reports[0][1],'active-deployment-session.json')===sessionFile,
    'ERP_PREVIEW_FALLBACK_SESSION_UNPROVEN');
  const nginx = nativeIngress();
  const assertIdle = () => {
    assertProtectedLock(repository);
    for (const file of [sessionFile,path.join(path.dirname(sessionFile),'active-deployment.jsonl'),
      path.join(state.root,'ingress-transition.json'),path.join(state.root,'protected-detach.json'),
      path.join(repository,'.deploy-state/system-recovery-backup-active.json')]) {
      assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined,'ERP_PREVIEW_FALLBACK_ACTIVE_OPERATION');
    }
    assert.ok(nginx.route === 'edge' && nginx.owner === null,'ERP_PREVIEW_FALLBACK_INGRESS_CHANGED');
    assert.deepEqual(nativeIngress(),nginx,'ERP_PREVIEW_FALLBACK_INGRESS_CHANGED');
    assertPrivatePreviewIngress(docker,nginx.id,'edge');
  };
  assertIdle();
  const history = await new BrowserRoutingStore({directory:path.join(state.root,'publications')}).readErpFrontendHistory();
  const attributed = [...state.publication.registry.builds,...Array.from(history.retiredFrontends.values(),entry=>entry.build)];
  const context = {repository,envFile,sessionFile,docker,assertIdle};
  for (const service of erpFrontendServices) {
    const row = inspectPreviewCarrier(docker,service);
    if (!row || attributed.some(build=>build.image === row.Image && erpFrontendService(build.slotId,build.id) === service
      && build.id === row.Config.Labels['io.sabalan.browser.build-id'])) continue;
    await reconcilePreviewCarrier(context,service,{removeOnly:true});
    assert.equal(inspectPreviewCarrier(docker,service),null,'ERP_PREVIEW_CARRIER_NOT_OWNED');
  }
}

// Use the startup reader before checkpoint and on restore, including when
// rollback loads an older edge that only understands the original journal.
async function edgeJournalEntries(root,kind) {
  const journal=new BrowserOperationJournal({directory:path.join(root,'journals',kind),instanceId:'0'.repeat(64)});
  await journal.initialize();
  if(kind!=='socket')return journal.offlinePending();
  await journal.bindRetainedSockets(path.join(root,'publications'));
  return journal.socketAdmissionHolds();
}

// The COMPLETE package copies recovery-coordination recursively, excluding
// deployment-* names. Publish only verified original bytes, never control tokens.
function checkpointSession(sessionFile) {
  try {
    assert.ok(path.isAbsolute(sessionFile) && path.basename(sessionFile)==='active-deployment-session.json');
    const session=JSON.parse(readPinnedContent(sessionFile,undefined,{maximum:1024**2}));
    const {deploymentId,phase,targetCommit,releaseId}=session;
    assert.equal(phase,'SERVICES_DRAINED');
    assert.match(releaseId,/^[A-Za-z0-9_-]{1,160}$/);
    assert.equal(deploymentId,'deploy-'+releaseId);
    assert.match(targetCommit,/^[a-f0-9]{40}$/);
    return {deploymentId,phase,targetCommit,releaseId};
  } catch {throw Error('ERP_EDGE_CHECKPOINT_SESSION_UNPROVEN');}
}

function checkpointOwner(repository,sessionFile,nginxId) {
  assertProtectedLock(repository);
  const {deploymentId,targetCommit,releaseId}=checkpointSession(sessionFile);
  const rows=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','inspect','--type=container',
    '--format','{{.Id}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{json .Mounts}}',
    nginxId,'sabalanerp-backend-1'],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','pipe']}).trim().split('\n');
  assert.equal(rows.length,2);
  const volumes=rows.map((line,i)=>{
    const [id,project,service,...raw]=line.split(' ');
    assert.match(id,/^[a-f0-9]{64}$/);
    if(!i)assert.equal(id,nginxId);
    assert.ok(project==='sabalanerp' && service===(i?'backend':'nginx'));
    const matches=JSON.parse(raw.join(' ')).filter(m=>m.Destination==='/app/recovery-coordination');
    assert.equal(matches.length,1);
    const [m]=matches;
    assert.ok(m.Type==='volume' && m.Name==='sabalanerp_recovery_coordination' && m.RW===Boolean(i));
    return {id,source:m.Source};
  });
  const directory=volumes[0].source;
  assert.ok(path.isAbsolute(directory) && directory===volumes[1].source && fs.realpathSync(directory)===directory);
  const stat=fs.lstatSync(directory);
  assert.ok(stat.isDirectory() && stat.uid===0 && !(stat.mode&0o022));
  const marker=JSON.parse(readPinnedContent(path.join(directory,'deployment-maintenance.json'),undefined,{maximum:1024**2}));
  assert.equal(marker.deploymentId,deploymentId);
  assert.equal(marker.releaseId,releaseId);
  return {directory,dev:stat.dev,ino:stat.ino,volumes,deploymentId,targetCommit,releaseId};
}

function syncEdgeDirectory(dir) {
  const fd=fs.openSync(dir,fs.constants.O_DIRECTORY|fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}

// The private staging tree is disposable. Flush all its files together
// before reading the copy back. Open the filesystem BEFORE writing so Linux
// reports delayed writeback errors through this same open file description.
// The final archive still has its own fsync, tar comparison and byte seal.
async function copyEdgeInventory(root,destination) {
  const fd=fs.openSync(destination,fs.constants.O_DIRECTORY|fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const device=fs.fstatSync(fd,{bigint:true}).dev;
    const result=await edgeInventory(root,destination,undefined,device);
    const flush=`import ctypes,os,sys
major,minor=map(int,os.uname().release.split('.')[:2])
if (major,minor)<(5,8): sys.exit(1)
libc=ctypes.CDLL(None,use_errno=True)
if libc.syncfs(3)!=0: sys.exit(1)`;
    execFileSync('/usr/bin/python3',['-ISB','-c',flush],{
      stdio:['ignore','pipe','pipe',fd],env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:120000
    });
    const current=fs.lstatSync(destination,{bigint:true}),held=fs.fstatSync(fd,{bigint:true});
    assert.ok(current.dev===device && held.ino===current.ino && fs.realpathSync(destination)===destination);
    return result;
  } finally {fs.closeSync(fd);}
}

// The caller validates the closed directory layout before assigning names.
// Each shard pins every byte of its own regular files and copies exclusively.
// Only the parent may flush the whole staging tree or publish an archive.
function measureFiles({root,relative,names,destination,device,measure}) {
  const hash=createHash('sha256'),identity=createHash('sha256');
  const usage=measure?new BigUint64Array(names.length*2):null;
  for(const [index,name] of names.entries()){
    assert.equal(path.dirname(name),relative);
    const source=path.join(root,name),st=fs.lstatSync(source,{bigint:true});
    const mode=Number(st.mode&0o7777n);
    assert.ok(st.isFile() && (mode===0o400 || mode===0o600));
    if(measure){usage[2*index]=st.size;usage[2*index+1]=st.blocks;}
    identity.update([st.dev,st.ino,st.mtimeNs,st.ctimeNs].join(':')+'\n');
    const bytes=readPinnedContent(source,undefined,{maximum:relative==='publications'?4*1024**2:4096});
    const after=fs.lstatSync(source,{bigint:true});
    assert.ok(st.ino===after.ino && st.dev===after.dev && st.ctimeNs===after.ctimeNs &&
      st.mtimeNs===after.mtimeNs && BigInt(bytes.length)===st.size && st.mode===after.mode);
    hash.update(name+':'+mode+':'+createHash('sha256').update(bytes).digest('hex')+'\n');
    if(destination){
      const fd=fs.openSync(path.join(destination,name),'wx',mode);
      try {
        assert.equal(fs.fstatSync(fd,{bigint:true}).dev,device);
        fs.writeFileSync(fd,bytes);
      } finally {fs.closeSync(fd);}
    }
  }
  return {count:names.length,bytes:hash.digest('hex'),identity:identity.digest('hex'),usage};
}

async function measureDirectory(input) {
  const {names}=input;
  if(names.length<8192)return [measureFiles(input)];
  const width=Math.ceil(names.length/6), tasks=[];
  for(let i=0;i<names.length;i+=width){
    const slice=names.slice(i,i+width);
    tasks.push(new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{execArgv:[],
        workerData:{kind:'sabalan-edge-inventory/v1',input:{...input,names:slice}}});
      let result,failed;
      worker.on('message',row=>{if(result)failed=true;result=row;});
      worker.on('error',err=>{failed=err;});
      worker.once('exit',code=>{
        if(failed || code!==0 || result?.count!==slice.length ||
          (input.measure && result.usage?.length!==2*slice.length))
          reject(failed instanceof Error?failed:new Error('ERP_EDGE_SHARD_FAILED'));
        else resolve(result);
      });
    }));
  }
  // A failed reader cannot leave another writer running past the lock.
  const finished=await Promise.allSettled(tasks);
  return finished.map(r=>{if(r.status==='rejected')throw r.reason;return r.value;});
}

if(!isMainThread && workerData?.kind==='sabalan-edge-inventory/v1')
  parentPort.postMessage(measureFiles(workerData.input));

// Closed inventory. The retirement socket is process state; neither it nor
// anything from the ACK outbox is opened as a file or included in the package.
async function edgeInventory(root,destination,capacity,device) {
  const hash=createHash('sha256'),identity=createHash('sha256'),journals=path.join(root,'journals');
  const pin=file=>{
    const st=fs.lstatSync(file,{bigint:true});
    capacity?.count(st);
    identity.update([st.dev,st.ino,st.mtimeNs,st.ctimeNs].join(':')+'\n');
  };
  assertTerminalAcksIdle(journals);
  const rules=new Map([['publications',/^published-\d{8}\.json$/],
    ['journals',/^transport-hold-deploy-20261228T164831Z-259d24e4a028c1e3-release\.json$/],
    ...['ui','api','socket'].map(kind=>['journals/'+kind,/^[0-9a-f]{32}\.(intent|complete)\.json$/]),
    ['journals/socket-durable-v1',/^[0-9a-f]{32}$/],['journals/terminal-acks',null]]);
  for(const [relative,pattern] of rules){
    const dir=path.join(root,relative),stat=fs.lstatSync(dir,{throwIfNoEntry:false});
    if(!stat && (relative==='journals/socket-durable-v1'||relative==='journals/terminal-acks'))continue;
    assert.ok(stat?.isDirectory() && stat.uid===0 && !(stat.mode&0o077) && fs.realpathSync(dir)===dir);
    pin(dir);
    hash.update(relative+'\n');
    if(destination)fs.mkdirSync(path.join(destination,relative),{mode:0o700});
    const names=[];
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const name=relative+'/'+entry.name;
      if(entry.isDirectory() && rules.has(name))continue;
      if(name==='journals/retirement.sock' && entry.isSocket())continue;
      assert.ok(entry.isFile() && pattern?.test(entry.name));
      names.push(name);
    }
    for(const part of await measureDirectory({root,relative,names,destination,device,measure:!!capacity})){
      if(capacity)for(let i=0;i<part.count;i++)
        capacity.count({size:part.usage[2*i],blocks:part.usage[2*i+1],isFile:()=>true});
      hash.update(part.bytes);
      identity.update(part.identity);
    }
    if(destination)syncEdgeDirectory(path.join(destination,relative));
  }
  if(destination){
    syncEdgeDirectory(path.join(destination,'journals'));
    syncEdgeDirectory(destination);
  }
  assertTerminalAcksIdle(journals);
  return {bytes:hash.digest('hex'),identity:identity.digest('hex')};
}

// A single literal archive keeps the COMPLETE manifest bounded even for
// large journals. Only the newly copied private staging tree enters tar.
async function packageEdge(stage,parent,recheck) {
  const temp=path.join(parent,'deployment-archive.tmp');
  const fd=fs.openSync(temp,'wx+',0o400);
  const options={cwd:stage,env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},timeout:300000};
  try {
    execFileSync('/usr/bin/tar',['--create','--format=ustar','--numeric-owner','--sort=name',
      '--file=-','journals','publications'],{...options,stdio:['ignore',fd,'pipe']});
    fs.fsyncSync(fd);
    const pin=()=>{
      const st=fs.fstatSync(fd,{bigint:true});
      assert.ok(st.isFile() && st.nlink===1n && st.uid===0n && st.size>0n && st.size%10240n===0n);
      return st;
    };
    const original=pin();
    const verify=file=>{
      const st=fs.lstatSync(file,{bigint:true});
      assert.ok(st.dev===original.dev && st.ino===original.ino && st.size===original.size &&
        st.mtimeNs===original.mtimeNs && st.nlink===1n && fs.realpathSync(file)===file);
    };
    verify(temp);
    execFileSync('/usr/bin/tar',['--compare','--numeric-owner','--file',temp],
      {...options,stdio:['ignore','pipe','pipe']});
    const digest=createHash('sha256'),buffer=Buffer.alloc(1024**2);
    let offset=0;
    for(;;){
      const size=fs.readSync(fd,buffer,0,buffer.length,offset);
      if(!size)break;
      digest.update(buffer.subarray(0,size));
      offset+=size;
    }
    assert.equal(BigInt(offset),original.size);
    await recheck();
    verify(temp);
    const target=path.join(parent,'state-'+digest.digest('hex')+'.tar');
    assert.ok(!fs.lstatSync(target,{throwIfNoEntry:false}));
    fs.renameSync(temp,target);
    syncEdgeDirectory(parent);
    verify(target);
    return path.basename(target);
  } finally {fs.closeSync(fd);}
}

async function checkpointEdge(repository,state,sessionFile,nginxId,retained=false) {
  try {
    const owner=checkpointOwner(repository,sessionFile,nginxId);
    const check=async root=>{
      const head=await new BrowserRoutingStore({directory:path.join(root,'publications')}).readPublication();
      assert.equal(head.publicationSha256,state.publication.publicationSha256);
      assert.equal(head.generation,state.publication.generation);
      for(const kind of ['ui','api','socket']){
        const pending=await edgeJournalEntries(root,kind);
        assert.equal(pending.length,kind==='socket' && retained ? 5 : 0);
      }
      assertTerminalAcksIdle(path.join(root,'journals'));
    };
    const recheck=()=>assert.deepEqual(checkpointOwner(repository,sessionFile,nginxId),owner);
    const parent=path.join(owner.directory,'erp-edge-'+owner.deploymentId);
    const stage=path.join(parent,'deployment-pending');
    const capacity=edgeCheckpointCapacity(owner.directory);
    const before=await edgeInventory(state.root,undefined,capacity);
    await check(state.root);
    recheck();
    // Exclusive parent under the deployment lock. No reuse after interruption.
    capacity.check(true);
    fs.mkdirSync(parent,{mode:0o700});
    syncEdgeDirectory(owner.directory);
    fs.mkdirSync(stage,{mode:0o700});
    assert.deepEqual(await copyEdgeInventory(state.root,stage),before);
    await check(stage);
    const copy=await edgeInventory(stage);
    assert.equal(copy.bytes,before.bytes);
    await check(state.root);
    assert.deepEqual(await edgeInventory(state.root),before);
    recheck();
    capacity.check(false);
    const name=await packageEdge(stage,parent,async()=>{
      assert.deepEqual(await edgeInventory(stage),copy);
      assert.deepEqual(await edgeInventory(state.root),before);
      recheck();
    });
    // Discard only the private copies made by this invocation. Never follow
    // a link, remove a pre-existing directory, or touch the live journal.
    assert.deepEqual(await edgeInventory(stage),copy);
    assert.equal(fs.realpathSync(stage),stage);
    assert.equal(path.dirname(stage),parent);
    assert.equal(path.basename(stage),'deployment-pending');
    fs.rmSync(stage,{recursive:true,force:false});
    syncEdgeDirectory(parent);
    assert.deepEqual(await edgeInventory(state.root),before);
    recheck();
    console.log(name);
  } catch(error) {
    if(error.message==='ERP_EDGE_CHECKPOINT_CAPACITY_UNPROVEN')throw error;
    throw Error('ERP_EDGE_CHECKPOINT_UNPROVEN');
  }
}

// A refresh retains the original publication and all supported carriers. It must
// never retire, acknowledge or replay an ambiguous transport. Bind this incident
// to the original instance and keep the original journal as a retirement hold.
async function retainedTransportFence(state,nginxId,sessionFile,mixed) {
  assert.equal(sessionFile,'/opt/sabalanerp/reports/deploy/active-deployment-session.json');
  const operation=checkpointSession(sessionFile);
  assert.match(operation.deploymentId,/^deploy-[a-zA-Z0-9_-]{1,43}$/);
  assert.equal(operation.phase,'SERVICES_DRAINED');
  const {before,holds,inspect,physical}=await observeStoppedTransport(state,nginxId,operation,mixed);
  const receipt={format:'sabalan-incident-transport-hold/v1',operation:operation.deploymentId,
    head:state.publication.publicationSha256,originalEdge:inspect()[1].Id,transport:before,
    businessOutcome:'UNKNOWN',retirementAllowed:false,holds};
  const dir='/var/lib/sabalan-blue-green';
  const file=path.join(dir,'transport-hold-'+operation.deploymentId+'.json');
  const fd=fs.openSync(file,'wx',0o400);
  try{fs.writeFileSync(fd,JSON.stringify(receipt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const parent=fs.openSync(dir,'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),receipt);
  if(mixed)return ()=>assert.deepEqual(physical(),before);
  console.error('ERP_REFRESH_TRANSPORT_CLOSED_RETAINED',holds.length);
}

async function observeStoppedTransport(state,nginxId,operation,mixed,created=null) {
  if(mixed) {
    assert.equal(operation.targetCommit,mixed.target);
    assert.equal(state.publication.generation,2);
  } else {
    assert.equal(operation.targetCommit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
    assert.equal(state.publication.publicationSha256,'c0cf1150c712884753be9349c416fbdd181f218a28ff90e022a54ae826dcf211');
    assert.equal(state.publication.generation,1);
  }
  assert.equal(state.adoption.deploymentId,'deploy-20261228T153353Z-f7aa9e9013212de8-release');
  const binding=mixed?.old??state.publication.registry.apiBindings[0];
  assert.equal(binding.buildId,mixed?state.publication.rollbackBuildId:state.publication.registry.current.erp);
  const roles=['nginx','erp-release-edge','backend','frontend'];
  if(mixed)roles.push('frontend-green',mixed.service);
  const inspect=()=>{
    // Only the pinned identity, lifecycle and Compose labels are needed.
    const fields='[{{json .Id}},{{json .Name}},{{json .Image}},{{json .Config.Labels}},'+
      '{{json .State.Status}},{{json .State.Running}},{{json .State.StartedAt}},{{json .State.FinishedAt}},'+
      '{{json .State.Pid}},{{json .State.ExitCode}},{{json .State.OOMKilled}},{{json .State.Dead}},'+
      '{{json .State.Restarting}},{{json .State.Paused}},{{json .RestartCount}},'+
      '{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}'+
      (created?',{{json .State.Error}},{{json .HostConfig.RestartPolicy}},{{json .HostConfig.AutoRemove}}':'')+']';
    const raw=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','inspect','--type=container',
      '--format',fields,...roles.map(role=>'sabalanerp-'+role+'-1')],
      {encoding:'utf8',timeout:12000,maxBuffer:2**20,stdio:['ignore','pipe','pipe']});
    return raw.trim().split('\n').map(line=>{
      const [Id,Name,Image,Labels,Status,Running,StartedAt,FinishedAt,Pid,ExitCode,OOMKilled,
        Dead,Restarting,Paused,RestartCount,health,error,restart,autoRemove]=JSON.parse(line);
      return {Id,Name,Image,Config:{Labels},RestartCount,...(created?{error,restart,autoRemove}:{}),State:{Status,Running,StartedAt,FinishedAt,Pid,
        ExitCode,OOMKilled,Dead,Restarting,Paused,Health:{Status:health}}};
    });
  };
  const physical=()=>{
    const rows=inspect();
    const [nginx,edge,backend,frontend,green,api]=rows;
    assert.equal(nginx.Id,nginxId);
    if(mixed) {
      // The exact replacement retains the original incident on the same journal.
      assert.equal(edge.Id,'8ad5d8dbc206b13e3f2be7a56e671d7610751c2d6fd5146ad8f5e964f72c0c24');
      assert.equal(edge.State.StartedAt,'2026-12-28T18:23:19.877791822Z');
      assert.equal(green.Image,mixed.current.image);
      assert.equal(green.Config.Labels['io.sabalan.browser.build-id'],mixed.current.id);
      assert.equal(api.Image,mixed.active.image);
      assert.equal(frontend.Config.Labels['io.sabalan.browser.build-id'],binding.buildId);
      assert.equal(rows.length,roles.length);
      for(const [i,row] of rows.entries()) {
        assert.equal(row.Config.Labels['com.docker.compose.project'],'sabalanerp');
        assert.equal(row.Config.Labels['com.docker.compose.service'],roles[i]);
        assert.equal(row.Name,'/sabalanerp-'+roles[i]+'-1');
        assert.ok(!row.State.Dead&&!row.State.Restarting&&!row.State.Paused&&!row.State.OOMKilled);
        assert.equal(row.State.Running,i<2);
      }
    } else {
      assert.equal(edge.Id,'aede43a5697a2a3c5ea5e91a8c7c094a8e4f6720b574ec1041c5514ac2082da2');
      assert.equal(edge.State.StartedAt,'2026-12-28T17:38:03.326242457Z');
    }
    assert.equal(edge.RestartCount,0);
    assert.equal(edge.Image,state.adoption.edgeImage);
    assert.equal(edge.State.Health.Status,'healthy');
    if(created) {
      assert.equal(backend.Image,binding.image);
      assert.notEqual(backend.Image,operation.controlImage);
      assert.equal(backend.Config.Labels['io.sabalan.performance.source-commit'],'c7cc8358d2a742f1d1623508d14060eabdbc0585');
      assert.equal(api.Config.Labels['io.sabalan.browser.build-id'],mixed.active.buildId);
      assert.deepEqual(createdReaderFacts([backend,api],mixed.service,mixed.active.buildId,true),created);
      assert.match(binding.image,/^sha256:[a-f0-9]{64}$/);
      const oldId=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','image','inspect',
        '--format','{{.Id}}',binding.image],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','pipe']});
      assert.equal(oldId,binding.image+'\n');
    } else assert.equal(backend.Image,binding.image);
    assert.equal(frontend.Image,state.adoption.blueImage);
    for(const row of created?[frontend,green]:rows.slice(2)) {
      assert.equal(row.State.Status,'exited');
      assert.equal(row.State.ExitCode,0);
      assert.equal(row.State.Pid,0);
      assert.equal(row.State.OOMKilled,false);
    }
    const pid=edge.State.Pid;
    assert.ok(pid>1);
    const net=fs.readlinkSync('/proc/'+pid+'/ns/net');
    assert.notEqual(net,fs.readlinkSync('/proc/self/ns/net'));
    const states=['tcp','tcp6'].flatMap(table=>fs.readFileSync('/proc/'+pid+'/net/'+table,'utf8')
      .trim().split('\n').slice(1).map(row=>row.trim().split(/\s+/)[3]));
    assert.ok(states.includes('0A'));
    return {net,pid,worker:backend.Id,finished:backend.State.FinishedAt,
      ...(mixed?{carriers:rows.map(r=>[r.Id,r.Image,r.State.StartedAt,r.State.FinishedAt,r.RestartCount])}:{}),
      quiet:states.every(s=>s==='0A'||s==='06')};
  };
  const pending=async()=>{
    const result=[];
    for(const kind of ['ui','api','socket']){
      const directory=path.join(state.root,'journals',kind);
      const entries=await edgeJournalEntries(state.root,kind);
      if(kind!=='socket')assert.equal(entries.length,0,'ERP_EDGE_PROTECTED_FALLBACK_PENDING_WORK');
      for(const row of entries){
        assert.equal(row.method,'GET');
        assert.equal(row.instanceId,'1a7865f7917c25445ff8921ca4f67706fb754358ee58c9d4899cb592e2f6d65f');
        assert.equal(row.registryIdentity,'535b25a8786ff91d9cd78143af9441aafa9ae815f90d110bb01cf03bbddcc574');
        assert.equal(row.generation,1);
        for(const key of ['buildId','image','slotId','manifestSha256'])assert.equal(row[key],binding[key]);
        const raw=fs.readFileSync(path.join(directory,row.id+'.intent.json'));
        assert.deepEqual(JSON.parse(raw),row);
        result.push({id:row.id,sha256:createHash('sha256').update(raw).digest('hex')});
      }
    }
    return result.sort((a,b)=>a.id.localeCompare(b.id));
  };
  let before=physical();
  for(let n=0;!before.quiet && n<10;n++){
    await new Promise(resolve=>setTimeout(resolve,500));
    before=physical();
  }
  assert.ok(before.quiet,'ERP_EDGE_TRANSPORT_STILL_OPEN');
  // The replacement reader must be able to open the exact same journal.
  // Never reach checkpoint with a fresh unclosed intent, even on quiet TCP.
  const prior=readPinnedContent(path.join(state.root,'journals','transport-hold-deploy-20261228T164831Z-259d24e4a028c1e3-release.json'),
    '852a733038102e737b5890f18d3f2df9337de3a550454e3fd0796cca14e3f063',{privatePlan:true,maximum:1107});
  const holds=await pending();
  assert.deepEqual(holds,JSON.parse(prior).holds,'ERP_REFRESH_RETIREMENT_HOLDS_CHANGED');
  assert.deepEqual(physical(),before);
  assert.deepEqual(await pending(),holds);
  assertTerminalAcksIdle(path.join(state.root,'journals'));
  assert.deepEqual(physical(),before);
  assertProtectedLock('/opt/sabalanerp');
  return {before,holds,inspect,physical};
}

// Reject an unreadable or slow history before creating a deployment session.
// Requests can still append records. Neither pass grants publication authority
// or replaces the two complete, physically fenced observations after closing.
export async function _reviewServingHistory() {
  const repository='/opt/sabalanerp';
  assertProtectedLock(repository);
  const state=await inspectProtectedErpFallback(repository);
  assert.ok(state);
  const histories=[];
  for (const kind of ['ui','api']) {
    const directory=path.join(state.root,'journals',kind);
    const journal=new BrowserOperationJournal({directory,instanceId:'0'.repeat(64)});
    await journal.initialize();
    histories.push(journal);
  }
  const scan=async()=>{
    const rows=[];
    for(const journal of histories)rows.push(await journal.reviewHttpHistory());
    assertProtectedLock(repository);
    return rows;
  };
  const first=await scan();
  const start=process.hrtime.bigint();
  const second=await scan();
  for (const [i,row] of second.entries()){
    assert.ok(!row.drained && row.records>=first[i].records);
    if(row.records===first[i].records)assert.deepEqual(row,first[i]);
  }
  // Leave half the rollback observer's allowance for the second full
  // traversal, live process measurements and socket hold verification.
  assert.ok(process.hrtime.bigint()-start<45000000000n,'ERP_EDGE_HISTORY_READ_BUDGET');
  assert.deepEqual(await inspectProtectedErpFallback(repository),state);
  return createHash('sha256').update(JSON.stringify(second)).digest('hex');
}

// A read-only census before recording SERVICES_DRAINED. Only the original
// checkpoint fence above can persist the incident under the drained session.
export async function _observeSmsStops(input) {
  return observeOriginalStops(input,'TRAFFIC_BLOCKED');
}

export async function _observeRollbackEdge(input) {
  return observeOriginalStops(input,'ROLLBACK_STARTED');
}

async function observeOriginalStops({deploymentId,nginxId,target,head},phase) {
  const repository='/opt/sabalanerp';
  const file=path.join(repository,'reports/deploy/active-deployment-session.json');
  assert.match(nginxId,/^[a-f0-9]{64}$/);
  assert.match(deploymentId,/^deploy-[a-zA-Z0-9_-]{1,43}$/);
  assertProtectedLock(repository);
  const bytes=readPinnedContent(file,undefined,{maximum:1024**2});
  const session=JSON.parse(bytes);
  assert.equal(session.deploymentId,deploymentId);
  assert.equal(session.phase,phase);
  assert.equal(session.targetCommit,target);
  const {state,old,service,active,current,previous}=await _smsFallbackPair({target,head});
  assert.equal(session.rollbackReleaseSet.backend,old.image);
  assert.equal(session.rollbackReleaseSet.frontend,previous.image);
  const receipt=()=>readPinnedContent('/var/lib/sabalan-blue-green/transport-hold-'+deploymentId+'.json',
    undefined,{privatePlan:true,maximum:65536});
  const saved=phase==='ROLLBACK_STARTED'?receipt():null;
  const {physical,before,holds}=await observeStoppedTransport(state,nginxId,session,
    {target,old,service,active,current});
  if(saved){
    assert.equal(holds.length,5);
    assert.deepEqual(JSON.parse(saved),{format:'sabalan-incident-transport-hold/v1',
      operation:deploymentId,head,originalEdge:before.carriers[1][0],transport:before,
      businessOutcome:'UNKNOWN',retirementAllowed:false,holds});
  }
  assert.deepEqual(await inspectProtectedErpFallback(repository),state);
  assert.ok(readPinnedContent(file,undefined,{maximum:1024**2}).equals(bytes));
  assert.deepEqual(physical(),before);
  if(saved)assert.ok(receipt().equals(saved));
  assertProtectedLock(repository);
  return createHash('sha256').update(JSON.stringify(before)).digest('hex');
}

// Inspect the exact rollback pair before Maintenance and again at capture.
// Expiry ends browser support only. Keep the original API binding and journal.
export async function _smsFallbackPair({target,head}) {
  const repository='/opt/sabalanerp';
  assert.equal(target,'e95bb9b9fe546efff1377e3347a08686d5ea6e03');
  assert.equal(head,'636020c4bf71e243b4eb19ea3695fdf1d6855357d1d0089505a7f19ce921cb78');
  const state=await inspectProtectedErpFallback(repository);
  assert.equal(state.publication.publicationSha256,head);
  const {registry,rollbackBuildId}=state.publication;
  assert.equal(state.publication.generation,2);
  assert.equal(registry.apiBindings.length,2);
  assert.equal(registry.builds.length,2);
  const old=registry.apiBindings.find(row=>row.buildId===rollbackBuildId);
  const active=registry.apiBindings.find(row=>row.buildId===registry.current.erp);
  assert.equal(old.slotId,'backend_single');
  const service=erpApiService(active);
  assert.match(service,/^backend-api-[a-f0-9]{48}$/);
  const current=registry.builds.find(row=>row.id===active.buildId);
  assert.equal(erpFrontendService(current.slotId,current.id),'frontend-green');
  const previous=registry.builds.find(row=>row.id===old.buildId);
  assert.equal(previous.id,registry.legacy.erp);
  assert.equal(previous.retiredAt,'2026-12-28T18:29:10.005Z');
  assert.equal(previous.supportUntil,'2026-12-29T18:30:10.005Z');
  assert.ok(Date.parse(previous.supportUntil)<=Date.now());
  assert.equal(current.retiredAt,null);
  assert.equal(current.supportUntil,null);
  assertProtectedLock(repository);
  return {state,old,service,active,current,previous};
}

// The original unresolved socket intents belong to the first publication.
// The pre-drain owner authenticates the current publication and all carriers.
// This entry only archives that state. It cannot change the active route.
export async function _captureSmsEdge({nginxId, target, head}) {
  const repository='/opt/sabalanerp';
  const sessionFile=path.join(repository,'reports/deploy/active-deployment-session.json');
  assert.match(nginxId,/^[a-f0-9]{64}$/);
  const owner=checkpointOwner(repository,sessionFile,nginxId);
  assert.equal(owner.targetCommit,target);
  const {state,old,service,active,current,previous}=await _smsFallbackPair({target,head});
  const recheck=async()=>{
    assertProtectedLock(repository);
    assert.deepEqual(checkpointOwner(repository,sessionFile,nginxId),owner);
    assert.deepEqual(await inspectProtectedErpFallback(repository),state);
    const session=JSON.parse(readPinnedContent(sessionFile,undefined,{maximum:1024**2}));
    assert.equal(session.bootstrap,false);
    assert.equal(session.maintenanceImages.format,'sabalan-maintenance-image-binding/v2');
    assert.equal(session.maintenanceImages.content.applicationCommit,target);
    assert.equal(session.maintenanceImages.content.images.backend.image,session.controlImage);
    assert.equal(session.rollbackReleaseSet.backend,old.image);
    assert.equal(session.rollbackReleaseSet.frontend,previous.image);
    assert.notEqual(session.controlImage,old.image);
    assert.equal(session.previousApplicationTopology,'erp-only');
    assert.equal(session.targetApplicationTopology,'erp-only');
    assert.equal(session.maintenanceImages.content.target.qaPlanSha256,null);
  };
  await recheck();
  const physical=await retainedTransportFence(state,nginxId,sessionFile,
    {target,old,service,active,current});
  await recheck();
  physical();
  await checkpointEdge(repository,state,sessionFile,nginxId,true);
  physical();
  await recheck();
}

// The same process must retain the actual pre-replacement observation.
// Never keep private inspect data or session material in this map.
const stageObservations=new WeakMap(),createdObservations=new WeakMap();

function createdReaderFacts(rows,service,buildId,live=false) {
  assert.ok(Array.isArray(rows) && rows.length===2);
  const facts=['backend',service].map(role=>{
    const row=rows.find(item=>item.Config.Labels['com.docker.compose.service']===role);
    const {State:s,Config:{Labels:labels}}=row;
    const restart=live?row.restart:row.HostConfig.RestartPolicy;
    assert.match(row.Id,/^[a-f0-9]{64}$/);
    assert.match(row.Image,/^sha256:[a-f0-9]{64}$/);
    assert.ok(row.Name==='/sabalanerp-'+role+'-1' && labels['com.docker.compose.project']==='sabalanerp' &&
      labels['com.docker.compose.oneoff']==='False' && s.Status==='created' && s.Pid===0 && s.ExitCode===0 &&
      [s.Running,s.Restarting,s.Paused,s.Dead,s.OOMKilled].every(flag=>flag===false) &&
      (live?row.error:s.Error)==='' && s.StartedAt==='0001-01-01T00:00:00Z' && s.FinishedAt===s.StartedAt &&
      row.RestartCount===0 && restart.Name==='no' && restart.MaximumRetryCount===0 &&
      (live?row.autoRemove:row.HostConfig.AutoRemove)===false);
    if(role!=='backend')assert.equal(labels['io.sabalan.browser.build-id'],buildId);
    return [row.Id,role,row.Image,role==='backend'?null:buildId];
  });
  assert.notEqual(facts[0][0],facts[1][0]);
  return facts;
}

export async function _observeSmsStageCreated({session,inventory,rows,stage}) {
  try {
    assert.ok(stageObservations.has(stage));
    const service=erpApiService({slotId:stageObservations.get(stage).slotId,buildId:stage.activeBuildId});
    const facts=createdReaderFacts(rows,service,stage.activeBuildId);
    const result=await observeSmsStage({session,inventory},{stage,facts});
    assert.deepEqual(createdReaderFacts(rows,service,stage.activeBuildId),facts);
    const previous=createdObservations.get(stage);
    if(previous!==undefined)assert.equal(previous,result.stagedFleetSha256);
    else createdObservations.set(stage,result.stagedFleetSha256);
    return result;
  } catch {throw Error('ERP_SMS_STAGE_CREATED_UNPROVEN');}
}

// Read only, under the installation owner's live guard, before replacing
// either original reader. Never infer permission to stage from this result.
export async function _observeSmsStageStops({session,inventory}) {
  return observeSmsStage({session,inventory},null);
}

async function observeSmsStage({session,inventory},created) {
  try {
    const repository='/opt/sabalanerp';
    const directory='/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data';
    const supplied={session,inventory};
    ({session,inventory}=structuredClone(supplied));
    const {deploymentId,releaseId,targetCommit:target,rollbackReleaseSet:rollback}=session;
    const head=inventory.publicationSha256;
    const sha=value=>createHash('sha256').update(value).digest('hex');
    assertProtectedLock(repository);
    assert.match(releaseId,/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/);
    assert.equal(deploymentId,'deploy-'+releaseId);
    assert.ok(session.phase==='MUTATION_STARTED' && session.bootstrap===false &&
      session.previousApplicationTopology==='erp-only' && session.targetApplicationTopology==='erp-only');
    assert.match(session.leaseToken,/^[a-f0-9]{64}$/);
    const binding=session.maintenanceImages;
    assert.ok(binding.format==='sabalan-maintenance-image-binding/v2' &&
      binding.content.applicationCommit===target && binding.content.images.backend.image===session.controlImage &&
      binding.content.target.qaPlanSha256===null && inventory.maintenanceSha256===binding.planSha256);
    assert.ok(inventory.format==='sabalan-biometric-reader-inventory/v1' &&
      inventory.deploymentId===deploymentId && inventory.releaseId===releaseId && inventory.targetCommit===target &&
      inventory.previousBackend===rollback.backend && inventory.candidateBackend===session.controlImage &&
      inventory.candidateBackend!==inventory.previousBackend);
    assert.equal(inventory.rollbackReleaseSetSha256,
      sha(JSON.stringify(Object.keys(rollback).sort().map(key=>[key,rollback[key]]))));
    const relative='erp-edge-'+deploymentId;
    const parent=path.join(directory,relative);
    const pin=st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.mode,st.uid,st.nlink];
    const read=(file,limit,mode)=>{
      const st=fs.lstatSync(file,{bigint:true});
      assert.equal(Number(st.mode&0o7777n),mode);
      const bytes=readPinnedContent(file,undefined,{maximum:limit});
      assert.deepEqual(pin(fs.lstatSync(file,{bigint:true})),pin(st));
      return {value:JSON.parse(bytes),stamp:[...pin(st),sha(bytes)]};
    };
    const evidence=()=>{
      assertProtectedLock(repository);
      const active=read(path.join(repository,'reports/deploy/active-deployment-session.json'),1024**2,0o600);
      assert.deepEqual(active.value,session);
      const receipt=read('/var/lib/sabalan-blue-green/transport-hold-'+deploymentId+'.json',65536,0o400);
      const hold=receipt.value;
      assert.ok(hold.format==='sabalan-incident-transport-hold/v1' && hold.operation===deploymentId &&
        hold.head===head && hold.businessOutcome==='UNKNOWN' && hold.retirementAllowed===false &&
        hold.holds.length===5 && hold.transport.quiet===true && hold.transport.carriers.length===6);
      // observeStoppedTransport records nginx first and the edge second.
      const [[nginxId,nginxImage],[edgeId],[workerId]]=hold.transport.carriers;
      assert.match(nginxId,/^[a-f0-9]{64}$/);
      assert.match(workerId,/^[a-f0-9]{64}$/);
      assert.ok(nginxImage===rollback.nginx && edgeId===hold.originalEdge && workerId===hold.transport.worker);
      const mountedWorker=created?created.facts[0][0]:workerId;
      const mounts=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','inspect','--type=container',
        '--format','{{.Id}} {{json .Mounts}}',nginxId,mountedWorker],
        {encoding:'utf8',timeout:12000,stdio:['ignore','pipe','pipe']}).trim().split('\n');
      assert.equal(mounts.length,2);
      for(const [index,line] of mounts.entries()){
        assert.equal(line.slice(0,65),[nginxId,mountedWorker][index]+' ');
        const shared=JSON.parse(line.slice(65)).filter(m=>m.Destination==='/app/recovery-coordination');
        assert.equal(shared.length,1);
        const [mount]=shared;
        assert.ok(mount.Type==='volume' && mount.Name==='sabalanerp_recovery_coordination' &&
          mount.Source===directory && mount.RW===Boolean(index));
      }
      const dirs=[directory,parent].map(dir=>{
        const st=fs.lstatSync(dir,{bigint:true});
        assert.ok(st.isDirectory() && st.uid===0n && !(st.mode&0o022n) && fs.realpathSync(dir)===dir);
        return [st.dev,st.ino];
      });
      const marker=read(path.join(directory,'deployment-maintenance.json'),8192,0o600);
      assert.ok(marker.value.deploymentId===deploymentId && marker.value.releaseId===releaseId);
      const metadata=read(path.join(directory,'deployment-checkpoint.json'),64*1024**2,0o600);
      const cp=metadata.value.canonicalMetadata;
      for(const key of ['id','deploymentId','releaseId','targetCommit','checksum','localVerified','remoteVerified','restoreVerified','manifestReadable'])
        assert.equal(metadata.value[key],cp[key]);
      assert.ok(cp.id===deploymentId && cp.deploymentId===deploymentId && cp.releaseId===releaseId &&
        cp.targetCommit===target && cp.localVerified===true && cp.remoteVerified===true &&
        cp.restoreVerified===true && cp.manifestReadable===true && cp.manifest.packageType==='COMPLETE');
      assert.deepEqual(cp.rollbackReleaseSet,rollback);
      assert.deepEqual(metadata.value.manifest,cp.manifest);
      assert.match(cp.checksum,/^[a-f0-9]{64}$/);
      const prefix='recovery-coordination/'+relative+'/';
      const entries=cp.manifest.components.filter(item=>item.path.startsWith(prefix));
      assert.equal(entries.length,1);
      const [entry]=entries;
      assert.match(entry.sha256,/^[a-f0-9]{64}$/);
      const name='state-'+entry.sha256+'.tar';
      assert.equal(entry.path,prefix+name);
      assert.deepEqual(fs.readdirSync(parent),[name]);
      const file=path.join(parent,name);
      const st=fs.lstatSync(file,{bigint:true});
      assert.ok(fs.realpathSync(file)===file && st.isFile() && st.uid===0n && st.nlink===1n &&
        (st.mode&0o7777n)===0o400n && st.size>0n && st.size%10240n===0n && entry.size===Number(st.size));
      return {nginxId,hold,file,archive:entry.sha256,stamp:pin(st),dirs,
        pins:[active.stamp,receipt.stamp,marker.stamp,metadata.stamp]};
    };
    const saved=evidence();
    const {state,old,service,active,current,previous}=await _smsFallbackPair({target,head});
    assert.ok(inventory.rollbackBuildId===old.buildId && rollback.backend===old.image && rollback.frontend===previous.image);
    assert.deepEqual(inventory.readers,state.publication.registry.apiBindings.map(row=>({
      service:erpApiService(row),buildId:row.buildId,image:row.image})));
    assert.equal(inventory.carriers.length,2);
    for(const [role,index] of [['backend',2],[service,5]]){
      const [id,image,birth,,restarts]=saved.hold.transport.carriers[index];
      const carrier=inventory.carriers.find(row=>row.service===role);
      assert.ok(carrier.id===id && carrier.image===image &&
        carrier.lifetimeSha256===sha(JSON.stringify([birth,restarts])));
    }
    const observation={slotId:active.slotId, digest:sha(JSON.stringify([saved,inventory,state],
      (_,value)=>typeof value==='bigint'?String(value):value))};
    if(created) {
      assert.deepEqual(stageObservations.get(created.stage),observation);
      assert.equal(created.facts[0][2],inventory.previousBackend);
      assert.equal(created.facts[0][2],old.image);
      assert.equal(created.facts[1][2],active.image);
      assert.ok(created.facts.every(([id])=>saved.hold.transport.carriers.every(([prior])=>prior!==id)));
    }
    const fd=fs.openSync(saved.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      assert.deepEqual(pin(fs.fstatSync(fd,{bigint:true})),saved.stamp);
      const hash=createHash('sha256'),buffer=Buffer.alloc(1024**2);
      try {
        for(;;){
          const n=fs.readSync(fd,buffer,0,buffer.length,null);
          if(!n)break;
          hash.update(buffer.subarray(0,n));
        }
        assert.equal(hash.digest('hex'),saved.archive);
      } finally { buffer.fill(0); }
      assert.deepEqual(pin(fs.fstatSync(fd,{bigint:true})),saved.stamp);
    } finally { fs.closeSync(fd); }
    const {before,holds,physical}=await observeStoppedTransport(state,saved.nginxId,session,
      {target,old,service,active,current},created?.facts);
    if(created) {
      // Only the two reader lifetimes change. The prior receipt remains intact.
      const expected=structuredClone(saved.hold.transport);
      const never='0001-01-01T00:00:00Z';
      expected.worker=created.facts[0][0];
      expected.finished=never;
      for(const [i,index] of [2,5].entries()){
        const [id,,image]=created.facts[i];
        expected.carriers[index]=[id,image,never,never,0];
      }
      assert.deepEqual(before,expected);
    } else assert.deepEqual(before,saved.hold.transport);
    assert.deepEqual(holds,saved.hold.holds);
    assert.deepEqual(await _smsFallbackPair({target,head}),{state,old,service,active,current,previous});
    assert.deepEqual(evidence(),saved);
    assert.deepEqual(physical(),before);
    assertTerminalAcksIdle(path.join(state.root,'journals'));
    assert.deepEqual(supplied,{session,inventory});
    assertProtectedLock(repository);
    const result=Object.freeze({publicationSha256:head,rollbackBuildId:old.buildId,activeBuildId:active.buildId,
      supportUntil:previous.supportUntil,archiveSha256:saved.archive,unknownCount:holds.length});
    if(created) {
      assert.deepEqual(result,created.stage);
      const sorted=[...created.facts].sort(([a],[b])=>a<b?-1:a>b?1:0);
      return Object.freeze({...result,stagedFleetSha256:sha(JSON.stringify(sorted))});
    }
    stageObservations.set(result,observation);
    return result;
  } catch { throw Error('ERP_SMS_STAGE_STOPS_UNPROVEN'); }
}

async function main() {
  const [mode,repository,nginxId,sessionFile] = process.argv.slice(2);
  if(mode==='verify-checkpoint'){
    try{
      const name=process.argv[6];
      assert.match(name,/^state-[a-f0-9]{64}\.tar$/);
      assert.match(nginxId,/^[a-f0-9]{64}$/);
      const owner=checkpointOwner(repository,sessionFile,nginxId);
      const {directory,deploymentId,releaseId,targetCommit}=owner;
      const relative='erp-edge-'+deploymentId;
      const parent=path.join(directory,relative);
      assert.deepEqual(fs.readdirSync(parent),[name]);
      const file=path.join(parent,name),stat=fs.lstatSync(file);
      assert.ok(stat.isFile() && stat.uid===0 && stat.nlink===1 && (stat.mode&0o7777)===0o400 &&
        stat.size>0 && stat.size%10240===0 && fs.realpathSync(file)===file);
      const metadata=JSON.parse(readPinnedContent(path.join(directory,'deployment-checkpoint.json'),
        undefined,{maximum:32*1024**2}));
      assert.ok(metadata.id===deploymentId && metadata.deploymentId===deploymentId &&
        metadata.releaseId===releaseId && metadata.targetCommit===targetCommit &&
        metadata.remoteVerified===true && metadata.localVerified===true &&
        metadata.restoreVerified===true && metadata.manifest.packageType==='COMPLETE');
      const prefix='recovery-coordination/'+relative+'/';
      const entries=metadata.manifest.components.filter(row=>row.path.startsWith(prefix));
      assert.equal(entries.length,1);
      assert.ok(entries[0].path===prefix+name && entries[0].sha256===name.slice(6,-4) &&
        entries[0].size===stat.size);
      assert.deepEqual(checkpointOwner(repository,sessionFile,nginxId),owner);
      return;
    } catch {throw Error('ERP_EDGE_CHECKPOINT_MANIFEST_UNPROVEN');}
  }
  if (mode === 'prepare-carriers') return prepareFallbackCarriers(repository,nginxId,sessionFile);
  if (mode === 'frontend-image') {
    assertProtectedLock(repository);
    const root = path.join(repository,'.deploy-state/erp-blue-green');
    const adoption = JSON.parse(readPinnedContent(path.join(root,'adopted.json'),undefined,{privatePlan:true,maximum:4096}));
    assert.equal(adoption.format,'sabalan-erp-edge-adoption/v1');
    assert.equal(fs.lstatSync(path.join(root,'protected-detach.json'),{throwIfNoEntry:false}),undefined,'ERP_EDGE_ALREADY_DETACHED');
    const directory = path.join(root,'publications');
    assert.ok(!fs.readdirSync(directory).some(entry=>entry.startsWith('.prepared-')),'ERP_EDGE_PREPARED_PUBLICATION_REQUIRES_INSPECTION');
    const {registry} = await new BrowserRoutingStore({directory}).readPublication();
    const current = registry.builds.find(build=>build.id===registry.current.erp);
    // Keep an enrolled canonical slot available for protected rollback. When
    // native retirement has vacated it, the active routed producer supplies
    // the immutable frontend image for the canonical release plan.
    const build = registry.builds.find(item=>erpFrontendService(item.slotId,item.id)==='frontend') ?? current;
    const role = erpFrontendService(build.slotId,build.id);
    const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock',...args],
      {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
    const id = docker(['ps','-q','--no-trunc','--filter','label=com.docker.compose.project=sabalanerp',
      '--filter','label=com.docker.compose.service='+role]).trim();
    assert.match(id,/^[a-f0-9]{64}$/,'ERP_EDGE_FRONTEND_CARRIER_REQUIRED');
    const [carrier] = JSON.parse(docker(['inspect',id]));
    assert.equal(carrier.Image,build.image,'ERP_EDGE_FRONTEND_IMAGE_CHANGED');
    assert.equal(carrier.Config.Labels['io.sabalan.browser.build-id'],build.id,'ERP_EDGE_FRONTEND_BUILD_CHANGED');
    assert.ok(carrier.State.Running && fs.readFileSync(`/proc/${carrier.State.Pid}/cgroup`,'utf8').includes(id),'ERP_EDGE_FRONTEND_CARRIER_CHANGED');
    console.log(build.image);
    return;
  }
  const state = await inspectProtectedErpFallback(repository);
  const capturing=mode==='refresh-drained'||mode==='drained';
  if(capturing)assert.ok(state,'ERP_EDGE_CHECKPOINT_SOURCE_REQUIRED');
  if (!state) return;
  if (mode === 'environment') {
    const ingress = JSON.parse(readPinnedContent(path.join(state.root,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
    const variables = {ERP_EDGE_FALLBACK:'1',DEPLOYMENT_ERP_EDGE_IMAGE:state.adoption.edgeImage,
      DEPLOYMENT_ERP_EDGE_ADDRESS:ingress.listenAddress,DEPLOYMENT_ERP_EDGE_NGINX_ADDRESS:ingress.ingressAddress,
      DEPLOYMENT_ERP_EDGE_SUBNET:state.adoption.ingressSubnet,DEPLOYMENT_ERP_EDGE_STATE_DIR:state.root,DEPLOYMENT_ERP_EDGE_SCRIPTS_DIR:here};
    for (const [key,value] of Object.entries(variables)) {
      assert.match(value,/^[A-Za-z0-9._:/-]+$/);
      console.log("export "+key+"='"+value+"'");
    }
    return;
  }
  assert.ok(['drained','restore','verify-detach','refresh-drained'].includes(mode));
  assertTerminalAcksIdle(path.join(state.root,'journals'));
  assert.match(nginxId,/^[a-f0-9]{64}$/);
  const docker = args => execFileSync('docker',['--host','unix:///var/run/docker.sock','exec',nginxId,...args],
    {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
  const maintenance=JSON.parse(docker(['cat','/app/recovery-coordination/deployment-maintenance.json']));
  assert.ok(maintenance.deploymentId,'ERP_EDGE_CANONICAL_MAINTENANCE_REQUIRED');
  if(capturing){
    const session=checkpointSession(sessionFile);
    assert.ok(maintenance.deploymentId===session.deploymentId && maintenance.releaseId===session.releaseId,
      'ERP_EDGE_CHECKPOINT_SESSION_UNPROVEN');
  }
  const rendered = docker(['nginx','-T']);
  if(mode==='refresh-drained' && state.adoption.deploymentId==='deploy-20261228T153353Z-f7aa9e9013212de8-release'){
    await retainedTransportFence(state,nginxId,sessionFile);
    return checkpointEdge(repository,state,sessionFile,nginxId,true);
  }
  if (mode !== 'drained' && mode !== 'refresh-drained') {
    const edge = /proxy_pass\s+http:\/\/erp-routing-ingress:3199\/?;/;
    if (mode === 'restore') {
      await edgeJournalEntries(state.root,'socket');
      assert.match(rendered,edge,'ERP_EDGE_RETAINED_INGRESS_REQUIRED');
      const {domain} = JSON.parse(readPinnedContent(path.join(state.root,'configuration','ingress.json'),undefined,{privatePlan:true,maximum:4096}));
      const buildId = state.publication.registry.current.erp;
      const probe = (resource, bound) => docker(['wget','-q','-O','-','--header','Host: '+domain,'--header','X-Forwarded-Proto: https',
        '--header','X-Forwarded-For: 127.0.0.1',...(bound ? ['--header','x-deployment-id: '+buildId] : []),
        'http://erp-routing-ingress:3199'+resource]);
      assertErpLoginBuild(probe('/login',false),buildId,'ERP_EDGE_RETAINED_PUBLICATION_REQUIRED');
      assert.deepEqual(JSON.parse(probe('/api/ready',true)),{ready:true,runtimeRole:'standalone'},'ERP_EDGE_RETAINED_BACKEND_NOT_READY');
      assertTerminalAcksIdle(path.join(state.root,'journals'));
      return;
    }
    assert.doesNotMatch(rendered,edge,'ERP_EDGE_PROTECTED_DIRECT_INGRESS_REQUIRED');
    assert.match(rendered,/proxy_pass\s+http:\/\/frontend:3000\/?;/,'ERP_EDGE_PROTECTED_DIRECT_INGRESS_REQUIRED');
  }
  for (const kind of ['ui','api','socket']) {
    assert.equal((await edgeJournalEntries(state.root,kind)).length,0,'ERP_EDGE_PROTECTED_FALLBACK_PENDING_WORK');
  }
  assertTerminalAcksIdle(path.join(state.root,'journals'));
  if(capturing)await checkpointEdge(repository,state,sessionFile,nginxId);
}

if (isMainThread && path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch(error => {console.error(error.message.split('\n')[0]);process.exitCode = 1;});
}
