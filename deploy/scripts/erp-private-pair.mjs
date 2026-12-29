// Private two-runtime observation. No publication, worker grant, migration or release entrypoint.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {verifyProtectedErpTarget} from './protected-erp-target.mjs';
import {inspectPreviewProject,previewGraph,nativeCapacity,erpApiEnvironment} from './erp-blue-green-preview.mjs';
import {erpWorkerSha256,erpApiCarrierPlan,erpApiCompose,verifyEphemeralApi,verifyErpApiClaim} from './erp-api-carrier.mjs';
import {assertPrivatePreviewIngress,previewCarrierSpec,validateEphemeralPreview} from './erp-preview-carriers.mjs';
import {validateInstalledApplicationGraph,readPinnedContent} from './prebuilt-release-plan.mjs';
import {manifestFrom,installPrivate,syncDirectory} from './qualified-erp-artifacts.mjs';

const root='/opt/sabalanerp', state=root+'/.deploy-state', base='/var/lib/sabalan-blue-green';
const here=path.dirname(fileURLToPath(import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const project='sabalanerp', net=project+'_app_network', owner='io.sabalan.private-observation';
const control=base+'/operator-b75a17557349045c66b5d2a8b9e54a603776d1c1';
const pin='3d133cc818d346ba28afe44d25f6810715f957cecc4313e4bf9409a7bd5d380e', target='0607764cfee13baed3ee7638acd966e5e711daaf';
const label='com.docker.compose.service',ui='frontend-green';
const worker='f7dc4933b1f9cd0107ae9d0e73f266c68ab04257d4db267167c97096e532e27b';
const digest=/^[0-9a-f]{64}$/;
let phase='entry';
function command(bin,args,input,cwd=root,timeout=330000) {
  const r=spawnSync(bin,args,{input,cwd,timeout,encoding:'utf8',maxBuffer:16777216,
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',HOME:'/root',LC_ALL:'C'},
    stdio:[input===undefined?'ignore':'pipe','pipe','pipe','ignore','ignore','ignore','ignore','ignore','ignore',9]});
  if(r.error||r.signal||r.status!==0) throw Error('COMMAND_FAILED_'+path.basename(bin)+'_'+(bin==='docker'?args[2]:'guard'));
  return r.stdout;
}
const docker=(args,input)=>command('docker',['--host','unix:///var/run/docker.sock',...args],input);
function inspect(id,type='container') {
  const rows=JSON.parse(docker(['inspect','--type',type,id]));
  assert.equal(rows.length,1);
  return rows[0];
}
function idle(){
  assertProtectedLock(root);
  for(const name of [state+'/erp-blue-green',state+'/engine.active',state+'/system-recovery-backup-active.json',
    root+'/reports/deploy/active-deployment-session.json',base+'/first-active.json','/etc/sabalan-runtime/private-green.json',
    '/etc/sabalan-runtime/erp-edge.json'])
    assert.equal(fs.lstatSync(name,{throwIfNoEntry:false}),undefined);
}
function directory(name,create=false) {
  if(create) {fs.mkdirSync(name,{mode:0o700});syncDirectory(path.dirname(name));}
  const st=fs.lstatSync(name);
  assert.ok(st.isDirectory() && st.uid===0 && (st.mode&0o777)===0o700 && fs.realpathSync(name)===name);
}
function guard(){
  idle();
  assert.equal(command('/usr/bin/python3',['-IB',control+'/deploy/scripts/green_stage_guard.py'],undefined,control).trim(),'GREEN_STORAGE_ONLY');
}
function ready(id,role) {
  const script="fetch('http://127.0.0.1:5000/api/ready',{signal:AbortSignal.timeout(6000)}).then(async r=>{if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()))})";
  assert.deepEqual(JSON.parse(docker(['exec',id,'node','-e',script])),{ready:true,runtimeRole:role});
}
function browser(row,expected) {
  const src=fs.readFileSync(here+'/erp-frontend-observation.cjs','utf8')+'\nmodule.exports.observeErpFrontend().then(v=>console.log(JSON.stringify(v)))';
  const observed=JSON.parse(docker(['exec','-i',row.Id,'node','-'],src));
  assert.equal(observed.id,expected.id);
  assert.equal(observed.narrowManifestSha256,expected.manifestSha256);
  assert.ok(observed.assets.length>0);
  return {id:observed.id,assets:observed.assets.length,sha256:observed.manifestSha256};
}
function load(pin) {
  const file=state+'/qualified-erp-'+pin+'/release.json';
  const m=manifestFrom(readPinnedContent(file,pin,{privatePlan:true,maximum:65536}),pin);
  for(const k of ['backend','frontend']) {
    const entry=m.images[k],image=entry.archiveGraph.index;
    const r=inspect(image,'image');
    validateInstalledApplicationGraph({...entry,image},r,'containerd');
    assert.equal(r.Config.Labels['io.sabalan.performance.source-commit'],m.commit);
  }
  return m;
}
function graphFor(plan,backend,manifest,nonce) {
  const environment=erpApiEnvironment({plan,backend,sourceHash:manifest.sourceHash,frontend:manifest.images.frontend.archiveGraph.index});
  const graph=erpApiCompose({plan,backend,environment}),svc=graph.services[plan.service];
  svc.restart='no';
  svc.mem_limit=1024**3;
  svc.labels[owner]=nonce;
  for(const m of svc.volumes) if(m.type==='volume') m.read_only=true;
  const env=svc.environment;
  env.SMS_IR_API_URL='http://127.0.0.1:9';
  env.SMS_IR_API_KEY='disabled-'+nonce;
  delete env.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH;
  delete env.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH;
  const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
  env.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH=env.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH=sha(JSON.stringify(canonical(graph)));
  return graph;
}
const compose=['compose','--project-directory',root,'--env-file','/dev/null','-p',project,'-f','-'];
function resolve(graph,service) {
  const o=JSON.parse(docker([...compose,'config','--format','json'],JSON.stringify(graph)));
  const s=o.services[service];
  assert.deepEqual(Object.keys(o.services),[service]);
  assert.ok(o.name===project && s.image===graph.services[service].image && s.restart==='no' &&
    !s.ports && !s.privileged && !s.build && o.networks.app_network.external && o.networks.app_network.name===net);
  return s;
}
function members(){
  return docker(['ps','--no-trunc','-aq','--filter','label=com.docker.compose.project=sabalanerp']).trim().split(/\s+/).sort();
}
function snapshot(r){return [r.Id,r.Image,r.State.StartedAt,r.State.Pid,r.RestartCount,r.NetworkSettings.Networks[net]?.IPAddress];}
function owned(row,service,image,nonce){
  const labels=row.Config.Labels;
  assert.ok(digest.test(row.Id)&&row.Name==='/sabalanerp-'+service+'-1'&&row.Image===image&&
    labels[owner]===nonce&&labels[label]===service&&labels['com.docker.compose.project']===project&&
    labels['com.docker.compose.oneoff']==='False'&&row.HostConfig.RestartPolicy.Name==='no'&&
    !row.HostConfig.Privileged&&!row.HostConfig.PublishAllPorts&&!Object.keys(row.HostConfig.PortBindings??{}).length&&
    Object.values(row.NetworkSettings.Ports??{}).every(v=>!v)&&row.RestartCount===0);
}
function persist(dir,name,value){
  const raw=Buffer.from(JSON.stringify(value)+'\n');
  installPrivate(dir+'/'+name+'.json',raw,sha(raw));syncDirectory(dir);
  console.log(name,sha(raw));
}

function inspectFleet(extra=[]) {
  const ids=members(), rows=JSON.parse(docker(['inspect','--type=container',...ids]));
  const network=inspect(net,'network');
  const {active}=inspectPreviewProject(rows,ids,network,true,new Set(extra));
  assert.deepEqual(Object.keys(active).sort(),['backend','frontend','nginx',...extra].sort());
  assertPrivatePreviewIngress(docker,active.nginx.Id,'direct');
  assert.equal(erpWorkerSha256(active.backend),worker);
  for(const role of ['backend','frontend','nginx'])assert.equal(active[role].State.Health.Status,'healthy');
  return {network,active};
}
const identity=f=>['backend','frontend','nginx'].map(k=>snapshot(f.active[k]));
function assertCapacity(limit,withPair=false){
  const {capacity:c}=nativeCapacity(root,withPair);
  assert.ok(c.availableMemory>=(withPair?512:2304)*1024**2 && c.diskBytes>16*1024**3);
  assert.ok(c.maxConnections-c.reservedConnections-c.clientConnections>=10+(withPair?0:limit));
}
function ensureEmpty(name) {
  if(!fs.existsSync(name))directory(name,true);
  directory(name);
  assert.deepEqual(fs.readdirSync(name),[]);
}
function recentClaim(file){
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile()&&stat.nlink===1&&stat.uid===0&&!(stat.mode&0o077)&&stat.size<=16384&&fs.realpathSync(file)===file);
  return JSON.parse(fs.readFileSync(file));
}
function proof(row,expectedPhase) {
  const records=docker(['logs','--tail','1000',row.Id]).split('\n').flatMap(line=>{
    try{return [JSON.parse(line)]}catch{return []}
  }).filter(x=>x?.kind==='backend_worker_state');
  const last=records.at(-1);
  assert.ok(last&&last.phase===expectedPhase&&last.runtimeRole==='erp-api'&&last.commit===target&&last.controlLock===null
    &&last.workerClaimSha256===worker && records.every(x=>x.schedulerStarted===false));
  return {phase:last.phase,schedulerStarted:last.schedulerStarted,worker:last.workerClaimSha256};
}
async function run(){
  process.umask(0o077);
  const [mode,nonce,planRef]=process.argv.slice(2);
  assert.ok(process.platform==='linux'&&process.getuid()===0&&process.argv.length===5&&['plan','observe'].includes(mode));
  assert.match(nonce,digest);
  const dir=base+'/pair-'+nonce;
  directory(base);directory(dir);
  assert.equal(process.cwd(),root);
  assert.equal(fs.readFileSync('/proc/self/cgroup','utf8').trim(),'0::/system.slice/sabalan-pair-'+nonce+'.service');
  assert.ok(fs.readFileSync(dir+'/authority','utf8')===mode+'\n'+pin+'\n'+nonce+'\n'+planRef+'\n');
  const stat=fs.lstatSync(dir+'/authority');
  assert.ok(stat.uid===0 && stat.nlink===1 && stat.isFile() && (stat.mode&0o777)===0o400 && Math.abs(Date.now()-stat.mtimeMs)<120000);
  assert.ok(!fs.existsSync(dir+'/intent.json'));
  guard();
  assert.equal(verifyProtectedErpTarget(root,root+'/deploy/.env.prod').qaPlanSha256,null);
  phase='images';
  const blue=load('21ab0d15bb0c2805f9f7715571eceac6f504c1e0230c761989974206f9fe421a'),green=load(pin);
  assert.equal(blue.commit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');assert.equal(green.commit,target);
  assert.notEqual(blue.browserId,green.browserId);
  phase='fleet';
  const before=inspectFleet(),prior=identity(before),backend=before.active.backend;
  for(const k of ['backend','frontend'])assert.equal(before.active[k].Image,blue.images[k].archiveGraph.index);
  const ids=members();
  const url=new URL(backend.Config.Env.find(x=>x.startsWith('DATABASE_URL=')).slice(13));
  const limit=Number(url.searchParams.get('connection_limit'));
  assert.ok(Number.isInteger(limit)&&limit>=1&&limit<=128);
  assertCapacity(limit);
  ready(backend.Id,'standalone');
  const old=browser(before.active.frontend,blue.images.frontend.browser);
  const serviceImage=green.images.frontend.archiveGraph.index;
  const graph=previewGraph(before.network,serviceImage,ui,nonce);
  graph.services[ui].restart='no';
  graph.services[ui].labels[owner]=nonce;
  resolve(graph,ui);
  const spec=previewCarrierSpec(green,pin,serviceImage,ui,before.network.Id,null);
  const intent={nonce,spec,createdAt:new Date().toISOString()};
  const apiFor=edgeAddress=>erpApiCarrierPlan({buildId:green.browserId,image:green.images.backend.archiveGraph.index,
    commit:target,workerSha256:worker,edgeAddress});
  // During planning only, render a configuration against the current frontend. No start.
  const provisional=apiFor(before.active.frontend.NetworkSettings.Networks[net].IPAddress);
  phase='plan';
  resolve(graphFor(provisional,backend,green,nonce),provisional.service);
  const volume=backend.Mounts.find(m=>m.Destination==='/app/recovery-coordination').Source;
  const slot=volume+'/erp-api/'+sha(green.browserId),claimFile=slot+'/deployment-runtime-native.json';
  assert.equal(fs.lstatSync(slot,{throwIfNoEntry:false}),undefined);
  assert.equal(fs.lstatSync(provisional.grants,{throwIfNoEntry:false}),undefined);
  assert.deepEqual(docker(['ps','-aq','--filter','label='+owner+'='+nonce]).trim(),'');
  if(mode==='observe'){
    assert.match(planRef,digest);
    const planDir=base+'/pair-'+planRef;
    directory(planDir);
    const previous=recentClaim(planDir+'/intent.json');
    const receipt=recentClaim(planDir+'/checked.json');
    assert.equal(receipt.intent,sha(fs.readFileSync(planDir+'/intent.json')));
    assert.equal(previous.nonce,planRef);
    assert.ok(previous.mode==='plan'&&previous.productionAdmission===false&&previous.worker===worker);
    assert.deepEqual(previous.spec,spec);assert.deepEqual(previous.prior,prior);
    assert.deepEqual(previous.ids,ids);assert.deepEqual(previous.old,old);
    assert.ok(Date.now()-receipt.time>=0 && Date.now()-receipt.time<900000);
  }else assert.equal(planRef,'-');
  persist(dir,'intent',{...intent,prior,old,ids,worker,mode,api:provisional.service,productionAdmission:false});
  if(mode==='plan'){guard();persist(dir,'checked',{time:Date.now(),intent:sha(fs.readFileSync(dir+'/intent.json'))});console.log('PLAN_ONLY');return}
  const started=Date.now();
  function anchor(extra=[]){
    idle();
    assert.ok(Date.now()-started<180000);
    const f=inspectFleet(extra);
    assert.deepEqual(identity(f),prior);
    assert.equal(f.network.Id,before.network.Id);
    return f;
  }
  const created=[];
  let api,liveClaim,completed=false;
  async function launch(g,svc) {
    const s=resolve(g,svc),image=s.image;
    idle();
    assert.deepEqual(members(),[...ids,...created.map(x=>x.id)].sort());
    persist(dir,'intent-'+svc,{svc,image,nonce});
    const attempt={svc,image};
    created.push(attempt);
    docker([...compose,'create','--no-build','--no-recreate','--pull','never',svc],JSON.stringify(g));
    const r=inspect(project+'-'+svc+'-1');
    owned(r,svc,image,nonce);
    assert.equal(r.State.Status,'created');
    attempt.id=r.Id;
    assert.equal(r.HostConfig.NetworkMode,net);
    assert.ok(r.Config.Labels['io.sabalan.performance.source-commit']===target);
    if(svc!==ui) {
      assert.ok(r.Mounts.every(m=>!m.RW||m.Source===slot&&m.Destination.endsWith('/erp-api/'+sha(green.browserId))));
      const env=Object.fromEntries(r.Config.Env.map(v=>[v.slice(0,v.indexOf('=')),v.slice(v.indexOf('=')+1)]));
      assert.ok(Object.entries(g.services[svc].environment).every(([k,v])=>env[k]===v.replaceAll('$$',()=>'$')));
      assert.equal(env.BACKEND_RUNTIME_ROLE,'erp-api');
      assert.equal(env.SMS_IR_API_URL,'http://127.0.0.1:9');
      assert.deepEqual(r.Config.Cmd,backend.Config.Cmd);
    }
    persist(dir,'birth-'+svc,{id:r.Id,created:r.Created,image});
    idle();
    docker(['start',r.Id]);
    for(let i=0;i<60;i++){
      await delay(1000);
      idle();
      const x=inspect(r.Id);owned(x,svc,image,nonce);
      assert.ok(x.State.Running);
      if(x.State.Health?.Status==='healthy')return x;
    }
    throw Error('HEALTH_TIMEOUT');
  }
  try{
    phase='frontend';
    anchor();
    const front=await launch(graph,ui);
    validateEphemeralPreview(front,intent,docker,p=>fs.readFileSync(p,'utf8'));
    const fresh=browser(front,green.images.frontend.browser);
    persist(dir,'private-browser',fresh);
    anchor([ui]);
    phase='prepare-api';
    api=apiFor(front.NetworkSettings.Networks[net].IPAddress);
    const apiGraph=graphFor(api,backend,green,nonce);
    for(const d of [api.grants,slot]){
      const parent=path.dirname(d);
      if(!fs.existsSync(parent))directory(parent,true);
      directory(parent);ensureEmpty(d);
    }
    phase='api';
    const row=await launch(apiGraph,api.service);
    phase='parallel';
    const current=anchor([ui,api.service]);
    assert.deepEqual(snapshot(current.active[ui]),snapshot(front));
    assert.deepEqual(snapshot(current.active[api.service]),snapshot(row));
    verifyEphemeralApi({row,binding:{...api.binding,buildId:api.buildId},workerSha256:worker,edgeAddress:api.edgeAddress,nonce});
    ready(backend.Id,'standalone');ready(row.Id,'erp-api');
    assertCapacity(limit,true);
    liveClaim=recentClaim(claimFile);
    const run=proof(row,'listening');
    assert.equal(erpWorkerSha256(inspect(backend.Id)),worker);
    persist(dir,'parallel',{old,fresh,api:snapshot(row),blue:snapshot(backend),run,claim:liveClaim.instanceId,productionAdmission:false});
    completed=true;
  } finally {
    const failedPhase=phase;
    const errors=[];
    for(const item of created.reverse()){
      try{
        idle();
        const matches=docker(['ps','--no-trunc','-aq','--filter','label='+owner+'='+nonce,'--filter','label='+label+'='+item.svc]).trim();
        if(!matches&&!item.id)continue;
        assert.match(matches,digest);
        if(item.id)assert.equal(matches,item.id);
        const row=inspect(matches);owned(row,item.svc,item.image,nonce);
        if(row.State.Running)docker(['stop','--timeout','-1',row.Id]);
        const end=inspect(row.Id);owned(end,item.svc,item.image,nonce);
        assert.ok(!end.State.Running&&!end.State.Pid&&['exited','created'].includes(end.State.Status));
        let terminal=null;
        if(item.svc!==ui && end.State.Status==='exited'){
          const closed=recentClaim(claimFile);
          verifyErpApiClaim({claim:closed,plan:api,interrupted:true});
          assert.ok(end.State.ExitCode===0&&closed.workerSha256===worker&&(!liveClaim||liveClaim.instanceId===closed.instanceId));
          terminal={phase:closed.phase,instance:closed.instanceId,databaseQuiet:closed.databaseQuiet,nativeReaped:closed.nativeReaped};
          if(completed)terminal.worker=proof(end,'drained');
        }
        persist(dir,'stopped-'+item.svc,{id:end.Id,exit:end.State.ExitCode,terminal});
        idle();docker(['rm',row.Id]);
      }catch(e){errors.push(e)}
    }
    if(errors.length){phase='closure';throw errors[0]}
    phase='return';
    assert.deepEqual(members(),ids);
    assert.deepEqual(identity(inspectFleet()),prior);
    guard();ready(backend.Id,'standalone');
    assert.deepEqual(browser(inspect(before.active.frontend.Id),blue.images.frontend.browser),old);
    persist(dir,'returned',{worker,prior,completed,productionAdmission:false});
    if(!completed)phase=failedPhase;
  }
}
run().catch(e=>{
  const frames=e.stack?.split('\n').filter(x=>x.includes('file:///')).slice(0,4).map(x=>x.match(/[\w-]+\.mjs:\d+:\d+/)?.[0]);
  console.error('PRIVATE_PAIR_STOPPED',phase,frames,e.code??'',/^COMMAND_FAILED_[\w-]+$/.test(e.message)?e.message:'');
  process.exitCode=1;
});
