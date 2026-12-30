import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeReaders} from '../deploy/scripts/biometric-primary-observation.mjs';

test('observer refuses unqualified callers, alternate session paths, and recovery commands', async ()=>{
  for (const arg of [{},{command:'installation-drain-recover'},{command:'installation-inventory',sessionPath:'/tmp/session'}]) {
    await assert.rejects(observeReaders(arg),/^Error: BIOMETRIC_PRIMARY_OBSERVATION_UNPROVEN$/);
  }
});

import {createHash} from 'node:crypto';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import child from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {BrowserRoutingStore} from '../deploy/scripts/browser-routing-store.mjs';

const sha = value=>createHash('sha256').update(value).digest('hex');
const file = obj=>Buffer.from(JSON.stringify(obj)+'\n');
const now = Date.now(), at = new Date(now-5000).toISOString();
const lease = {databaseOid:'75',systemIdentifier:'123',holder:[77,'10000.000000'],expires:now+120000};
// Model the SQL owner's exported read-only observation. Test the live
// collection and guardian checks without opening a service or Engine socket.
const hooks = registerHooks({resolve(name,context,next) {
  if (name === './biometric-registry-host.mjs' && context.parentURL.endsWith('?fixture'))
    return {shortCircuit:true,url:'data:text/javascript,export const observeBiometricLease=async()=>('+encodeURIComponent(JSON.stringify(lease))+')'};
  return next(name,context);
}});
const {observeReaders:observe} = await import('../deploy/scripts/biometric-primary-observation.mjs?fixture');
hooks.deregister();

function fixture(t) {
  const repository = '/opt/sabalanerp', state = repository+'/.deploy-state', reports = repository+'/reports/deploy';
  const volume = 'sabalanerp_recovery_coordination', coordination = '/var/lib/docker/volumes/'+volume+'/_data';
  const identity = {deploymentId:'deploy-live',releaseId:'live',targetCommit:'a'.repeat(40)};
  const maintenanceSha256 = sha('maintenance'), sessionPath = reports+'/active-deployment-session.json';
  const input = {...identity,operationId:sha('request'),command:'installation-inventory',kind:'installation-gate',
    maintenanceSha256,recoveryHandoff:sha('handoff'),sessionPath};
  const rollbackReleaseSet = Object.fromEntries(['backend','frontend','nginx','postgres'].map(k=>[k,'sha256:'+sha(k)]));
  const controlImage = 'sha256:'+sha('next');
  const maintenanceImages = {planSha256:maintenanceSha256,content:{applicationCommit:identity.targetCommit,
    images:{backend:{image:controlImage}},target:{composeFile:'docker-compose.prod.yml',qaPlanSha256:null}}};
  const session = {...identity,maintenanceImages,controlImage,rollbackReleaseSet,phase:'TRAFFIC_BLOCKED',
    leaseToken:sha('secret'),bootstrap:false,previousApplicationTopology:'erp-only',targetApplicationTopology:'erp-only'};
  const rows = [];
  function append(phase,event,details) {
    const row = {sequence:rows.length+1,at,deploymentId:identity.deploymentId,phase,event,previousHash:rows.at(-1)?.hash??null,details};
    rows.push({...row,hash:sha(JSON.stringify(row))});
  }
  append('PREFLIGHT','deployment-prepared',{maintenanceImages});
  append('LEASE_ACQUIRED','database-lease-acquired');
  append('MAINTENANCE_REQUESTED','phase-transition');
  append('MAINTENANCE_REQUESTED','lease-heartbeat');
  append('MAINTENANCE_REQUESTED','maintenance-activated');
  append('TRAFFIC_BLOCKED','phase-transition');
  append('TRAFFIC_BLOCKED','lease-heartbeat',{leaseExpiresAt:new Date(lease.expires).toISOString()});
  const journal = reports+'/active-deployment.jsonl';
  const scope = '/etc/sabalan-runtime/biometric-reader-observation.json';
  const receipt = state+'/edge-advisory-deploy-live.json';
  const claim = {clusterIdentifier:'123',commandSha256:sha('["sh","scripts/start-backend.sh"]\n'),
    format:'sabalan-runtime-native/v1',guardian:{bootId:'boot',pid:1,pidNamespace:'pid:[1]',startTicks:'101'},
    initialDatabase:{name:'sabalanerp',oid:'75'},instanceId:'a'.repeat(48),lock:{device:'1',inode:'11'},
    namespace:'sabalan-rt-'+'a'.repeat(48),phase:'ACTIVE',role:'standalone'};
  const files = new Map([[sessionPath,file(session)],[journal,Buffer.concat(rows.map(file))],
    [scope,file({...identity,format:'sabalan-biometric-reader-observation/v1',maintenanceSha256,rollbackInventory:sha('rollback')})],
    [receipt,file({session:[...lease.holder,'postgres','123']})],
    [coordination+'/deployment-maintenance.json',file({...identity,activatedAt:at})],
    [coordination+'/deployment-runtime-native.json',file(claim)],[coordination+'/deployment-runtime-control.lock',Buffer.from('x')],
    ['/proc/14/fd/9',Buffer.from('x')],['/proc/14/fdinfo/9','lock: 1: FLOCK ADVISORY WRITE 1 08:02:11 0 EOF'],
    ['/proc/14/cgroup',sha('backend')],['/proc/sys/kernel/random/boot_id','boot'],
    ['/proc/14/stat','(guardian) '+'1 '.repeat(19)+'101']]);
  const dirs = [reports,state,coordination,'/etc/sabalan-runtime'];
  const stat = (name,options)=>{
    if (!dirs.includes(name) && !files.has(name)) {
      if (options?.throwIfNoEntry === false) return;
      throw new Error('missing fixture '+name);
    }
    const num = options?.bigint ? BigInt : Number;
    return {isFile:()=>files.has(name),isDirectory:()=>dirs.includes(name),isSymbolicLink:()=>false,uid:num(0),ino:num(11),
      dev:num(1),nlink:num(1),size:num(files.get(name)?.length??0),mode:num([receipt,scope].includes(name)?0o400:0o600)};
  };
  const platform = Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{value:'linux'});
  const uid = process.geteuid;
  process.geteuid = ()=>0;
  t.after(()=>{
    Object.defineProperty(process,'platform',platform);
    if (uid) process.geteuid = uid;
    else delete process.geteuid;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(path,'resolve',path.posix.resolve);
  t.mock.method(path,'isAbsolute',path.posix.isAbsolute);
  for (const [k,v] of Object.entries({lstatSync:stat,statSync:stat,fstatSync:stat,realpathSync:p=>p,
    readlinkSync:()=>'pid:[1]',readdirSync:()=>[],openSync:p=>p,readFileSync:p=>files.get(p),closeSync:()=>{}}))
    t.mock.method(fs,k,v);
  const buildId='build_test';
  t.mock.method(BrowserRoutingStore.prototype,'readPublication',async()=>({publicationSha256:sha('head'),rollbackBuildId:null,
    registry:{current:{erp:buildId},legacy:{erp:buildId},builds:[{id:buildId,application:'erp',manifestSha256:sha('manifest')}],
      apiBindings:[{slotId:'backend_single',buildId,image:rollbackReleaseSet.backend,manifestSha256:sha('owner'),
        browserManifestSha256:sha('manifest')}]}}));
  const all = ['backend','nginx'].map(service=>({
    Id:sha(service),Name:'/sabalanerp-'+service+'-1',RestartCount:0,Image:rollbackReleaseSet[service],
    Config:{Env:['JWT_SECRET=private-value'],Labels:{'com.docker.compose.project':'sabalanerp',
      'com.docker.compose.oneoff':'False','com.docker.compose.service':service}},
    State:{Status:'running',Running:true,Pid:14,StartedAt:at,Health:{Status:'healthy'},Dead:false,Error:'',
      Restarting:false,Paused:false,OOMKilled:false},
    HostConfig:{Privileged:false,AutoRemove:false,RestartPolicy:{Name:'unless-stopped'}},
    Mounts:[{Type:'volume',Name:volume,Source:coordination,Destination:'/app/recovery-coordination',RW:service==='backend'}]
  }));
  const probe = {status:'503',count:0};
  t.mock.method(child,'execFileSync',(program,args)=>{
    if (program === '/usr/bin/docker') return args[1]==='ps'?all.map(r=>r.Id).join('\n'):JSON.stringify(all);
    assert.equal(program,'/usr/bin/curl');
    const urls = args.filter(value => value.startsWith('https://'));
    assert.deepEqual(urls.map(value=>new URL(value).pathname),['/healthz','/','/api/ready']);
    assert.equal(args.filter(value=>value==='/dev/null').length,3);
    assert.ok(args.includes('--fail-early') && !args.includes('-L'));
    probe.count += urls.length;
    return [urls[0].includes('inquiry.')?'410':'200',probe.status,probe.ready ?? '503'].join('\n');
  });
  let clock = now;
  t.mock.method(Date,'now',()=>++clock);
  syncBuiltinESMExports();
  return {input,session,files,journal,receipt,probe,all};
}

test('two live inventory reads retain the exact journal and exclude environment and lease secret',async t=>{
  const {input,session,files,journal,probe} = fixture(t);
  const result = await observe(input);
  assert.equal(result.deployment,files.get(journal).toString());
  assert.equal(probe.count,24);
  assert.equal(result.source.fleet[0].container,sha('backend'));
  assert.ok(result.source.observedAt < result.readback.observedAt);
  assert.deepEqual(result.source,{...result.readback,observedAt:result.source.observedAt});
  assert.ok(!JSON.stringify(result).includes(session.leaseToken));
  assert.ok(!JSON.stringify(result).includes('private-value'));
});

for (const name of ['advisory','journal','open ingress','open API','unsupported reader','unenrolled pointer','guardian']) {
  test('reader observation withholds output after '+name+' drift',async t=>{
    const {input,files,journal,receipt,probe,all} = fixture(t);
    if (name==='advisory') files.set(receipt,file({session:[78,'10000.000000','postgres','123']}));
    if (name==='journal') files.set(journal,Buffer.from(files.get(journal).toString().replace('lease-heartbeat','expired')));
    if (name==='open ingress') probe.status='200';
    if (name==='open API') probe.ready='200';
    if (name==='unsupported reader') all[0].Config.Env.push('BIOMETRIC_WORKSTATION_REGISTRY_DIR=/tmp');
    if (name==='unenrolled pointer') files.set('/var/lib/sabalanerp/biometric-registry',file({}));
    if (name==='guardian') files.set('/proc/14/fdinfo/9','');
    await assert.rejects(observe(input),/^Error: BIOMETRIC_PRIMARY_OBSERVATION_UNPROVEN$/);
  });
}
