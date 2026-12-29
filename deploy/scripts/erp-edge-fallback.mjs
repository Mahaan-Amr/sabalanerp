import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  if(kind!=='socket')return journal.pending();
  await journal.bindRetainedSockets(path.join(root,'publications'));
  return journal.socketAdmissionHolds();
}

// A refresh retains the original publication and all supported carriers. It must
// never retire, acknowledge or replay an ambiguous transport. Bind this incident
// to the original instance and keep the original journal as a retirement hold.
async function retainedTransportFence(state,nginxId,sessionFile) {
  const operation=JSON.parse(fs.readFileSync(sessionFile));
  assert.equal(sessionFile,'/opt/sabalanerp/reports/deploy/active-deployment-session.json');
  assert.match(operation.deploymentId,/^deploy-[a-zA-Z0-9_-]{1,43}$/);
  assert.equal(operation.phase,'SERVICES_DRAINED');
  assert.equal(operation.targetCommit,'c7cc8358d2a742f1d1623508d14060eabdbc0585');
  assert.equal(state.publication.publicationSha256,'c0cf1150c712884753be9349c416fbdd181f218a28ff90e022a54ae826dcf211');
  assert.equal(state.publication.generation,1);
  assert.equal(state.adoption.deploymentId,'deploy-20261228T153353Z-f7aa9e9013212de8-release');
  const [binding]=state.publication.registry.apiBindings;
  assert.equal(binding.buildId,state.publication.registry.current.erp);
  const inspect=()=>JSON.parse(execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','inspect','--type=container',
    ...['nginx','erp-release-edge','backend','frontend'].map(role=>'sabalanerp-'+role+'-1')],
    {encoding:'utf8',timeout:12000,maxBuffer:2**20}));
  const physical=()=>{
    const [nginx,edge,backend,frontend]=inspect();
    assert.equal(nginx.Id,nginxId);
    assert.equal(edge.Id,'aede43a5697a2a3c5ea5e91a8c7c094a8e4f6720b574ec1041c5514ac2082da2');
    assert.equal(edge.State.StartedAt,'2026-12-28T17:38:03.326242457Z');
    assert.equal(edge.RestartCount,0);
    assert.equal(edge.Image,state.adoption.edgeImage);
    assert.equal(edge.State.Health.Status,'healthy');
    assert.equal(backend.Image,binding.image);
    assert.equal(frontend.Image,state.adoption.blueImage);
    for(const row of [backend,frontend]) {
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
  const receipt={format:'sabalan-incident-transport-hold/v1',operation:operation.deploymentId,
    head:state.publication.publicationSha256,originalEdge:inspect()[1].Id,transport:before,
    businessOutcome:'UNKNOWN',retirementAllowed:false,holds};
  const dir='/var/lib/sabalan-blue-green';
  const file=path.join(dir,'transport-hold-'+operation.deploymentId+'.json');
  const fd=fs.openSync(file,'wx',0o400);
  try{fs.writeFileSync(fd,JSON.stringify(receipt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const parent=fs.openSync(dir,'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),receipt);
  console.log('ERP_REFRESH_TRANSPORT_CLOSED_RETAINED',holds.length);
}

async function main() {
  const [mode,repository,nginxId,sessionFile] = process.argv.slice(2);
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
  if (mode==='refresh-drained')assert.ok(state);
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
  assert.ok(JSON.parse(docker(['cat','/app/recovery-coordination/deployment-maintenance.json'])).deploymentId,'ERP_EDGE_CANONICAL_MAINTENANCE_REQUIRED');
  const rendered = docker(['nginx','-T']);
  if(mode==='refresh-drained' && state.adoption.deploymentId==='deploy-20261228T153353Z-f7aa9e9013212de8-release'){
    assert.equal(JSON.parse(docker(['cat','/app/recovery-coordination/deployment-maintenance.json'])).deploymentId,JSON.parse(fs.readFileSync(sessionFile)).deploymentId);
    return retainedTransportFence(state,nginxId,sessionFile);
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
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch(error => {console.error(error.message.split('\n')[0]);process.exitCode = 1;});
}
