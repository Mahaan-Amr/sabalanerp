import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isIPv4} from 'node:net';
import {posix as path} from 'node:path';
import fs from 'node:fs';
import {assertBiometricCarrier,biometricApiMount,registrySource,registryTarget,verifyBiometricFleet} from './biometric-registry-binding.mjs';
import {erpApiSlot,erpApiService} from './browser-release-routing.mjs';

const network = 'sabalanerp_app_network';
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const grantMount = '/run/sabalan-api-grants';
const coordination = '/app/recovery-coordination';
export const legacyApiHealthTest = ['CMD','node','-e',"fetch('http://127.0.0.1:5000/api/ready',{signal:AbortSignal.timeout(2000)}).then(async r=>process.exit(r.ok&&(await r.json()).runtimeRole==='erp-api'?0:1))"];
// The same Compose graph can launch a retained image. A missing header alone
// cannot identify it: an unavailable receipt store also omits that header.
// The bundled modules can only require proof, never substitute for it.
const apiHealthTest = ['CMD','node','-e',
  "fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)})"
  + ".then(async r=>{const body=await r.json(),cap=r.headers.get('x-sabalan-realtime-receipts');"
  + "const files=require('node:fs').readdirSync('/app/dist/services');"
  + "const terminal=files.includes('realtimeTerminal.js'),store=files.includes('realtimeReceiptStore.js');"
  + "process.exit(r.ok&&body.ready===true&&body.runtimeRole==='erp-api'&&"
  + "(terminal&&store?cap==='durable-v1':!terminal&&!store&&cap===null)?0:1)}).catch(()=>process.exit(1))"];

// A retained API has no public admission while the shared marker exists.
// Verify the live guardian, its precise Worker and the closed HTTP listener.
// Without a marker the original API readiness/DB check is mandatory.
export const retainedMaintenanceTest = ['CMD','node','-e',String.raw`
const fs=require('node:fs'), crypto=require('node:crypto'), assert=require('node:assert/strict');
const root='/app/recovery-coordination/', env=process.env;
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function read(file) {
  const stat=fs.lstatSync(file);
  assert(stat.isFile() && stat.uid===0 && stat.nlink===1 && stat.size<=16384 &&
    !(stat.mode & 0o077) && fs.realpathSync(file)===file);
  return fs.readFileSync(file);
}
function marker() {
  try {return read(root+'deployment-maintenance.json');}
  catch (error) {if(error.code!=='ENOENT')throw error;return null;}
}
async function probe() {
  assert(env.BACKEND_RUNTIME_ROLE==='erp-api' && env.ERP_API_IMAGE==='sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13' &&
    env.APP_COMMIT==='0607764cfee13baed3ee7638acd966e5e711daaf');
  const slot=hash(env.ERP_API_BUILD_ID);
  assert('backend-api-'+slot.slice(0,48)==='backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54');
  const before=marker();
  const response=await fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)});
  const body=await response.json();
  if(!before) {
    assert(response.status===200 && body.ready===true && body.runtimeRole==='erp-api' && !marker());
    return;
  }
  const m=JSON.parse(before);
  assert(/^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(m.deploymentId) &&
    m.deploymentId==='deploy-'+m.releaseId && Number.isFinite(Date.parse(m.activatedAt)));
  assert.equal(response.status,503);
  assert.deepEqual(body,{ready:false});
  const dir=root+'erp-api/'+slot+'/';
  const file=dir+'deployment-runtime-native.json';
  const workerFile=root+'deployment-runtime-native.json';
  const active=read(file), original=read(workerFile);
  const api=JSON.parse(active), worker=JSON.parse(original);
  assert(api.role==='erp-api' && api.phase==='ACTIVE' && worker.role==='standalone' && worker.phase==='ACTIVE' &&
    api.format===worker.format && api.format==='sabalan-runtime-native/v1' &&
    api.workerSha256===hash(original) && api.clusterIdentifier===worker.clusterIdentifier &&
    api.buildId===env.ERP_API_BUILD_ID && api.commit===env.APP_COMMIT && api.edgeAddress===env.ERP_API_EDGE_IPV4);
  assert.deepEqual(api.initialDatabase,worker.initialDatabase);
  assert.deepEqual(api.connection,worker.connection);
  const guard=api.guardian, fd=fs.statSync('/proc/1/fd/9',{bigint:true});
  const lock=fs.lstatSync(dir+'deployment-runtime-control.lock',{bigint:true});
  assert(guard.pid===1 && guard.pidNamespace===fs.readlinkSync('/proc/1/ns/pid') &&
    guard.startTicks===fs.readFileSync('/proc/1/stat','utf8').split(') ').at(-1).split(' ')[19] &&
    guard.bootId===fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim() &&
    lock.isFile() && lock.nlink===1n && fd.ino===lock.ino && fd.dev===lock.dev &&
    api.lock.inode===String(fd.ino) && api.lock.device===String(fd.dev) &&
    fs.readFileSync('/proc/1/fdinfo/9','utf8').split('\n').some(line=>/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+/.test(line) &&
      line.trim().endsWith(':'+fd.ino+' 0 EOF')));
  assert(read(file).equals(active) && read(workerFile).equals(original) && before.equals(marker()));
}
probe().then(()=>process.exit(0),()=>process.exit(1));
`];

export function erpApiCarrierPlan({buildId,image,commit,workerSha256,edgeAddress}) {
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  assert.match(commit,/^[a-f0-9]{40}$/);
  assert.match(workerSha256,digest);
  assert.ok(isIPv4(edgeAddress) && /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(edgeAddress));
  const binding = {slotId:erpApiSlot(buildId),image,manifestSha256:sha(image+':'+commit)};
  const service = erpApiService({...binding,buildId});
  return {service,buildId,image,commit,workerSha256,edgeAddress,binding,
    grants:'/var/lib/sabalan-blue-green/api-grants/'+sha(buildId)};
}

export function verifyErpApiClaim({claim,plan,interrupted=false,rebinding=false}) {
  assert.ok(claim.format==='sabalan-runtime-native/v1' && claim.role==='erp-api'
    && claim.buildId===plan.buildId && claim.commit===plan.commit && claim.edgeAddress===plan.edgeAddress
    && digest.test(claim.workerSha256),'ERP_API_NATIVE_IDENTITY_CHANGED');
  if (interrupted || (rebinding && claim.phase==='QUIESCENT')) {
    assert.ok(claim.phase==='QUIESCENT' && claim.nativeReaped===true && claim.databaseQuiet===true
      && claim.nativeStatus===0,'ERP_API_DRAIN_UNPROVEN');
  } else {
    assert.ok(claim.phase==='ACTIVE' && claim.workerSha256===plan.workerSha256,'ERP_API_WORKER_CHANGED');
  }
}

function readClaim(file,maximum=16384) {
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.uid===0 && !(stat.mode & 0o077)
    && stat.size<=maximum && fs.realpathSync(file)===file,'ERP_API_NATIVE_CUSTODY');
  return fs.readFileSync(file);
}

// Mirror runtimeNativeAuthority's Maintenance-only SMS boundary. Inspect
// metadata only, including parent binds and files remounted under aliases.
const smsFiles = ['/run/sabalan-native-sms.json','/run/sabalan-native-sms-drain.json',
  '/run/sabalan-buyer-sms-hold.json','/run/sabalan-sms-installation.json'];

function overlapsSmsFile(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return true;
  const name=path.resolve(value);
  return name==='/' || smsFiles.some(file=>name===file || file.startsWith(name+'/') || name.startsWith(file+'/'));
}

function assertNoSmsMaintenanceContext(config,mounts) {
  assert.ok(Array.isArray(config.Env) && !config.Env.some(line=>line.startsWith('DEPLOYMENT_SMS_'))
    && !Object.keys(config.Volumes??{}).some(overlapsSmsFile)
    && !mounts.some(m=>overlapsSmsFile(m.Destination) || (m.Source && overlapsSmsFile(m.Source))),
    'ERP_API_MAINTENANCE_CONTEXT');
}

function envOf(row) {
  assertNoSmsMaintenanceContext(row.Config,row.Mounts);
  const env = Object.fromEntries(row.Config.Env.map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1)]));
  assert.equal(Object.keys(env).length,row.Config.Env.length);
  return env;
}

export function assertServingContext(row,qa=false) {
  assertNoSmsMaintenanceContext(row.Config,row.Mounts);
  const control=['SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256'];
  assert.ok(!row.Config.Env.some(line=>control.includes(line.split('=',1)[0]))
    && !row.Mounts.some(m=>m.Destination==='/run/sabalan-native-accounting.json'),
    'ERP_API_MAINTENANCE_CONTEXT');
  assertBiometricCarrier(row,qa);
}

// Observe the activation already committed by Maintenance. Never initialize
// a missing cutoff from application configuration during a traffic switch.
export function assertDispatchActivation(row,effectiveAt) {
  assertServingContext(row);
  const env=envOf(row);
  const cutoff=env.DISPATCH_DELIVERY_RECEIPTS_EFFECTIVE_AT;
  assert.ok(typeof effectiveAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+03:30$/.test(cutoff)
    && Number.isFinite(Date.parse(cutoff)) && new Date(cutoff).toISOString()===effectiveAt
    && env.SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID==='269419'
    && env.SMS_IR_ENVIRONMENT==='production' && env.SMS_IR_API_KEY && env.JWT_SECRET,
    'ERP_DISPATCH_ACTIVATION_UNPROVEN');
}

function volumeFor(row,writable=true) {
  const matches=row.Mounts.filter(m=>m.Destination===coordination);
  assert.ok(matches.length===1 && matches[0].Type==='volume' && matches[0].RW===writable
    && matches[0].Name==='sabalanerp_recovery_coordination','ERP_API_COORDINATION_REQUIRED');
  return matches[0].Source;
}

function verifyGuardian(row,claim,directory) {
  const proc='/proc/'+row.State.Pid;
  assert.ok(fs.readFileSync(proc+'/cgroup','utf8').includes(row.Id)
    && claim.guardian.pidNamespace===fs.readlinkSync(proc+'/ns/pid') && claim.guardian.pid===1
    && claim.guardian.bootId===fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()
    && claim.guardian.startTicks===fs.readFileSync(proc+'/stat','utf8').split(') ').at(-1).split(' ')[19]);
  const named=fs.lstatSync(directory+'/deployment-runtime-control.lock',{bigint:true});
  const fd=fs.statSync(proc+'/fd/9',{bigint:true});
  assert.ok(named.isFile() && named.nlink===1n && named.dev===fd.dev && named.ino===fd.ino
    && claim.lock.inode===String(fd.ino) && claim.lock.device===String(fd.dev)
    && fs.readFileSync(proc+'/fdinfo/9','utf8').split('\n').some(line=>/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+/.test(line)
      && line.trim().endsWith(':'+fd.ino+' 0 EOF')),'ERP_API_NATIVE_LOCK_CHANGED');
}

export function erpWorkerSha256(backend) {
  assertServingContext(backend);
  const raw=readClaim(volumeFor(backend)+'/deployment-runtime-native.json');
  const claim=JSON.parse(raw);
  assert.ok(claim.format==='sabalan-runtime-native/v1' && claim.role==='standalone' && claim.phase==='ACTIVE'
    && backend.State.Health.Status==='healthy' && backend.State.Running
    && backend.Config.Labels['com.docker.compose.service']==='backend'
    && claim.commandSha256===sha('["sh","scripts/start-backend.sh"]\n'));
  verifyGuardian(backend,claim,volumeFor(backend));
  return sha(raw);
}

// The original API responds 503 to its own role-only readiness test during
// Maintenance. Never reuse this result for serving, launch or publication.
const predecessorId = '54af2b78e0ab4edb2b6c35d831ea25127316a88b17818d10bbb383b4f2361f8c';
const predecessorImage = 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13';
const predecessorService = 'backend-api-eef95fa19bdf392147f29ef40d825e292a10511308981c54';
// Signed recoveries returned the original container without changing Env.
// Select the exact pair by the authenticated runtime claim, never by image.
// Its immutable Env stays in the captured hash. Only newly rendered copies
// use the Worker from the verified ACTIVE claim.
const recoveredApi = 'c9c95abaccb69c72e67a8932f8687083283422f9e00b0d0ec0ac02d713e3bc80';
const recoveredWorker = '02f6ee323039ae92ba04d24ce4566d616518e524e9471edcc81dc98b8573a707';
const originalWorker='57b9b17193fc38626e1cb9e892663189b6f11e5f9394ff127b225c438a405e7e';
const recoveredPairs=new Map([
  [recoveredApi,{worker:recoveredWorker,started:'2026-12-31T05:36:47.097753166Z',
    previous:'991d0617eaa71f330fba3a37fb41c4b3bebeae35906372f6e18b9d98d6b4f664'}],
  ['ca4a61d898ccb0d6beb0c25ff47aa70b73b08bcf9d753cfe47559d037b2181b4',{worker:'8c2ae1d3e8f7a53eb31844ac4e911b9e42e63837d49c1fb6b46c4d63f2b53171',
    started:'2026-12-31T14:56:15.49273546Z',previous:'800c98e5d06b6d81dba221134a2a94595cbd5e63c05801b31b6e97c95b105a59'}],
  ['c46f31403f9f797c143005143faf5b06206260a3dd177d8bf60923fdfeff2983',{worker:'25aedd46e6bb51936760664321daeb76b1a3c6fb62208dbd054f89c85e16693e',
    started:'2026-12-31T16:06:05.459457294Z',previous:'618b2670fa0decd70cce22a7540fe03dae41864222f94fce9b0ad9d373e9d847'}],
  ['7ddc214657a87af628d34f5463fe57479ce5bdf88d883eb2158fda0733b50285',{worker:'5b32c65b718c162f4e038db64dcb80917aa6642ff6fbfa860c0e5087f1fc25db',
    started:'2027-01-01T08:48:33.801436385Z',previous:'4771e9f6a674e7f19f9646a5529c2941c9b525b0b171bfeea62bca1674b3ac62'}],
  ['1269c6d9f8874926c7d9df0cc5b6c56ecc12aed96cff7b7e708accdb26504f80',{worker:'c080603c891e6ca2b7e139b3e0bc2202722ccb52ccc791cc653d8b05c4cc6a3b',
    started:'2027-01-01T11:27:03.712463884Z',previous:'bc6b4e4853770a98701a869f852f28b53f5a6598d95b56857a2df0b09ea504d4'}],
  ['3a007442a427b9d8f3b0301cc08fbe070140138165ab2f6970c7f16a9e75c8eb',{worker:'65113a49ab0681d2437ab0b2f7f8dd2978608c3a780f7d585ed39616b93bb042',
    started:'2027-01-01T18:15:55.954725893Z',previous:'efa00bb3e2e213e2c301f667668e84f93fb2d0c4631ffc963e34380a03cfab0d'}],
  ['2cd7e56069b74bd163061454922b87aa036ecbfe7e85f9b23633da5ace6f74fa',{worker:'d9fc2f7cb1ba5adfb0cb63703e6c9bd27725deef7b7807af164fa2d63026db4a',
    started:'2027-01-01T20:22:13.430858246Z',previous:'a5409ea911f4bccc0d84215cbe89f6dbb6538c4e806560c4edd1e20585856176'}]
]);
export function configuredRetainedWorker(predecessor, worker) {
  assert.ok(typeof worker === 'string' && digest.test(worker));
  const pair=recoveredPairs.get(predecessor.activeClaimSha256);
  if(predecessor.id!==predecessorId || !pair)return worker;
  assert.equal(worker,pair.worker);
  return originalWorker;
}

export function retainedWorkerBinding(predecessor, configured, worker) {
  assert.equal(configured,configuredRetainedWorker(predecessor,worker));
  return worker;
}

export function closedPredecessor(carrier) {
  return carrier.id === predecessorId && carrier.image === predecessorImage &&
    carrier.service === predecessorService && carrier.health === 'maintenance-closed';
}

// A retained role-only Docker health check cannot succeed while this
// deployment's marker is present. The wait loop may retry only a refused
// loopback connection, never a wrong status or a malformed body.
export function waitForClosedApi(id, timeout) {
  assert.ok(id === predecessorId && Number.isSafeInteger(timeout) && timeout > 0);
  const probe = `fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)})
    .then(async r=>{if(r.status===503 && (await r.text())==='{"ready":false}')console.log('closed')},
      e=>{if(e.cause?.code==='ECONNREFUSED')console.log('starting')})`;
  const value=execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','exec',id,'node','-e',probe],
    {env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],timeout:Math.min(5000,timeout),encoding:'utf8',maxBuffer:4096});
  assert.ok(value==='closed\n' || value==='starting\n');
  return value==='closed\n';
}

// Observation only, never serving readiness. Both the installation owner
// and the independent native observer pin the exact intent and heartbeat.
// The independent issuer also checks this claim against the archived terminal.
export function recoveredApiClosure(row,deploymentId,scope) {
  const {heartbeat,inventorySha256,recoveryIntentSha256,workerSha256,previousSha256}=scope;
  const {Config:config,State:state,Image:image,Id:container}=row;
  const service=config.Labels['com.docker.compose.service'];
  const env=envOf(row);
  assert.ok([heartbeat,inventorySha256,recoveryIntentSha256,workerSha256,previousSha256]
    .every(v=>typeof v==='string' && digest.test(v)) && /^deploy-[a-zA-Z0-9_-]{1,153}$/.test(deploymentId));
  assert.ok(closedPredecessor({id:container,image,service,health:'maintenance-closed'}) &&
    config.Labels['io.sabalan.performance.source-commit']==='0607764cfee13baed3ee7638acd966e5e711daaf' &&
    row.RestartCount===0 && state.Status==='running' && state.Pid>1 && state.Running===true &&
    [state.Dead,state.Paused,state.Restarting,state.OOMKilled].every(v=>v===false) && state.Error==='' &&
    ['starting','unhealthy'].includes(state.Health.Status) && env.BACKEND_RUNTIME_ROLE==='erp-api' &&
    env.ERP_API_IMAGE===image && env.APP_COMMIT===config.Labels['io.sabalan.performance.source-commit'] &&
    env.ERP_API_WORKER_SHA256===originalWorker);
  assert.deepEqual(config.Healthcheck.Test,legacyApiHealthTest);
  const root=volumeFor(row,false),slot=sha(env.ERP_API_BUILD_ID);
  assert.equal(root,'/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data');
  assert.equal('backend-api-'+slot.slice(0,48),service);
  const api=root+'/erp-api/'+slot;
  const dir='/var/lib/sabalan-blue-green/api-grants/'+slot;
  const reports='/opt/sabalanerp/reports/deploy/';
  const files=[root+'/deployment-maintenance.json',reports+'active-deployment-session.json',
    reports+'biometric-reader-recovery-'+deploymentId+'.json',api+'/deployment-runtime-native.json',
    root+'/deployment-runtime-native.json',dir+'/'+workerSha256+'.json'];
  const capture=()=>files.map((p,i)=>{
    const s=fs.lstatSync(p,{bigint:true});
    assert.equal(s.mode&0o7777n,i===2?0o400n:0o600n);
    return {bytes:readClaim(p,i===1?1024**2:i===2?65536:16384),stamp:[s.dev,s.ino,s.ctimeNs]};
  });
  const before=capture();
  const [marker,session,intent,claim,worker,grant]=before.map(f=>JSON.parse(f.bytes));
  const [,,,active,native,actualGrant]=before;
  assert.ok(session.phase==='TRAFFIC_BLOCKED' && session.deploymentId===deploymentId &&
    marker.deploymentId===deploymentId && marker.releaseId===session.releaseId &&
    deploymentId==='deploy-'+session.releaseId && intent.deploymentId===deploymentId &&
    intent.releaseId===session.releaseId && intent.targetCommit===session.targetCommit &&
    intent.maintenanceSha256===session.maintenanceImages.planSha256 &&
    intent.format==='sabalan-biometric-reader-recovery-intent/v1' && intent.heartbeat===heartbeat &&
    intent.inventorySha256===inventorySha256 && intent.order.at(-1)===container &&
    sha(before[2].bytes)===recoveryIntentSha256 &&
    Date.parse(marker.activatedAt)<Date.parse(state.StartedAt) &&
    Number(before[2].stamp[2]/1000000n)<=Date.parse(state.StartedAt));
  assert.ok(claim.phase==='ACTIVE' && claim.role==='erp-api' && claim.previousSha256===previousSha256 &&
    !recoveredPairs.has(sha(active.bytes)) && claim.buildId===env.ERP_API_BUILD_ID && claim.commit===env.APP_COMMIT &&
    isIPv4(claim.edgeAddress) && claim.edgeAddress===env.ERP_API_EDGE_IPV4 && claim.workerSha256===workerSha256 &&
    claim.format==='sabalan-runtime-native/v1' && claim.format===worker.format &&
    worker.role==='standalone' && worker.phase==='ACTIVE' && sha(native.bytes)===workerSha256 &&
    worker.clusterIdentifier===claim.clusterIdentifier && worker.initialDatabase.name==='sabalanerp' &&
    worker.guardian.bootId===claim.guardian.bootId);
  assert.deepEqual(claim.initialDatabase,worker.initialDatabase);
  assert.deepEqual(claim.connection,worker.connection);
  assert.deepEqual(grant,{container,format:'sabalan-api-rebind/v1',image,service,workerSha256});
  assert.equal(actualGrant.bytes.toString(),JSON.stringify({container,format:'sabalan-api-rebind/v1',image,service,workerSha256})+'\n');
  verifyGuardian(row,claim,api);
  assert.ok(waitForClosedApi(container,5000));
  verifyGuardian(row,claim,api);
  assert.deepEqual(capture(),before);
  return {status:503,bodySha256:sha('{"ready":false}'),heartbeat,inventorySha256,recoveryIntentSha256,
    previousSha256,workerSha256,claimSha256:sha(active.bytes),grantSha256:sha(actualGrant.bytes)};
}

export function blockedApiHealth(row, deploymentId) {
  const {Config:config,State:state} = row;
  const service = config.Labels['com.docker.compose.service'];
  if (row.Id !== predecessorId || !deploymentId) {
    assert.equal(state.Health?.Status,'healthy');
    return 'healthy';
  }
  assert.ok(service === predecessorService && row.Image === predecessorImage &&
    config.Labels['io.sabalan.performance.source-commit'] === '0607764cfee13baed3ee7638acd966e5e711daaf' &&
    row.RestartCount === 0 &&
    state.Running && !state.Paused && !state.Restarting && !state.Dead && !state.OOMKilled &&
    state.Error === '' && state.Health.Status === 'unhealthy' && state.Health.FailingStreak >= 10);
  assert.deepEqual(config.Healthcheck.Test,legacyApiHealthTest);
  const marker = volumeFor(row,false)+'/deployment-maintenance.json';
  assert.equal(marker,'/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-maintenance.json');
  const slot = predecessorService.slice('backend-api-'.length);
  const build = config.Env.filter(line=>line.startsWith('ERP_API_BUILD_ID='));
  assert.equal(build.length,1);
  const id = sha(build[0].slice('ERP_API_BUILD_ID='.length));
  assert.equal(id.slice(0,48),slot);
  const native = readClaim(volumeFor(row,false)+'/erp-api/'+id+'/deployment-runtime-native.json');
  const pair=recoveredPairs.get(sha(native));
  assert.ok(pair && state.StartedAt===pair.started);
  const claim=JSON.parse(native);
  assert.equal(claim.previousSha256,pair.previous);
  assert.equal(claim.workerSha256,pair.worker);
  const grantPath='/var/lib/sabalan-blue-green/api-grants/'+id+'/'+pair.worker+'.json';
  const grant=readClaim(grantPath);
  assert.equal(grant.toString(),JSON.stringify({container:row.Id,format:'sabalan-api-rebind/v1',
    image:row.Image,service,workerSha256:pair.worker})+'\n');
  const bytes = readClaim(marker);
  const value = JSON.parse(bytes);
  const session = JSON.parse(readClaim('/opt/sabalanerp/reports/deploy/active-deployment-session.json'));
  assert.ok(session.phase === 'TRAFFIC_BLOCKED' && session.deploymentId === deploymentId &&
    value.deploymentId === deploymentId && value.releaseId === session.releaseId &&
    'deploy-'+value.releaseId === deploymentId && Date.parse(value.activatedAt) > Date.parse(state.StartedAt));
  const probe = `fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)})
    .then(async r=>{if(r.status===503 && (await r.text())==='{"ready":false}')console.log('closed')})`;
  assert.equal(execFileSync('/usr/bin/docker',['--host=unix:///var/run/docker.sock','exec',row.Id,'node','-e',probe],
    {env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],timeout:5000,encoding:'utf8'}),'closed\n');
  assert.deepEqual(readClaim(marker),bytes);
  assert.deepEqual(readClaim(grantPath),grant);
  assert.deepEqual(readClaim(volumeFor(row,false)+'/erp-api/'+id+'/deployment-runtime-native.json'),native);
  return 'maintenance-closed';
}

export function verifyErpApiCarrier(input) {
  return verifyCarrier(input,'unless-stopped');
}

const createdApiCommand = Object.freeze(['sh','scripts/with-backend-control-ownership.sh','sh','scripts/start-backend.sh']);

function createdApiBinds(plan, volumeSource) {
  const directory='/erp-api/'+sha(plan.buildId);
  return [[grantMount,plan.grants,false],['/run/sabalan-postgres','/run/sabalan-postgres',false],
    [coordination+directory,volumeSource+directory,true],[registryTarget,registrySource,false]];
}

// The Engine reports rslave for the writable coordination subdirectory
// under its own volume root despite an empty Compose BindOptions object.
// The complete effective tuple must still match the original census hash.
export function nativeApiSlotBind(mount, service) {
  const slot = /^\/app\/recovery-coordination\/erp-api\/([a-f0-9]{64})$/.exec(mount.Destination)?.[1];
  return Boolean(slot && service === 'backend-api-' + slot.slice(0,48) &&
    mount.Type === 'bind' && mount.Mode === '' && mount.Propagation === 'rslave' && mount.RW === true &&
    mount.Source === '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/erp-api/' + slot);
}

// The archived API and the stopped carrier must use the same fixed mounts.
export function recoveryApiMounts(plan) {
  assert.deepEqual(plan,erpApiCarrierPlan(plan));
  const volume='sabalanerp_recovery_coordination';
  const source='/var/lib/docker/volumes/'+volume+'/_data';
  const binds=createdApiBinds(plan,source).map(([target,origin,writable])=>Object.freeze({
    type:'bind',source:origin,target,readOnly:!writable,createHostPath:false,propagation:'rprivate',
  }));
  return Object.freeze([Object.freeze({type:'volume',name:volume,target:coordination,
    readOnly:true,noCopy:true}),...binds]);
}

// Data for comparing a replacement against its drained predecessor. No
// Compose graph, runnable command, credentials, or permission to start it.
export function createdErpApiCarrierPlan({binding,priorWorker,claim,carrier}) {
  try {
    const {buildId,image}=binding;
    const {commit,edgeAddress}=claim;
    const plan=erpApiCarrierPlan({buildId,image,commit,workerSha256:priorWorker,edgeAddress});
    verifyErpApiClaim({claim,plan,interrupted:true});
    assert.deepEqual(binding,{...plan.binding,buildId,browserManifestSha256:binding.browserManifestSha256});
    assert.ok(carrier.service===plan.service && carrier.image===image && carrier.status==='running' && (carrier.health==='healthy'||closedPredecessor(carrier)) &&
      [carrier.id,carrier.mountsSha256,carrier.activeClaimSha256,priorWorker].every(v=>typeof v==='string' && digest.test(v)) &&
      claim.activeClaimSha256===carrier.activeClaimSha256 && claim.workerSha256===priorWorker &&
      claim.commandSha256===sha('["sh","scripts/start-backend.sh"]\n'));
    return Object.freeze({
      format:'sabalan-created-erp-api-plan/v1',service:plan.service,image,buildId,
      name:'/sabalanerp-'+plan.service+'-1',
      command:createdApiCommand,
      predecessor:Object.freeze({id:carrier.id,mountsSha256:carrier.mountsSha256,
        activeClaimSha256:carrier.activeClaimSha256,terminalClaimSha256:sha(JSON.stringify(claim))}),
      state:'created',networkMode:network,publishAllPorts:false,ports:Object.freeze([]),
      restart:'no',maximumRetryCount:0,autoRemove:false,privileged:false,
      requiredLabels:Object.freeze({'com.docker.compose.project':'sabalanerp','com.docker.compose.service':plan.service,
        'com.docker.compose.oneoff':'False','io.sabalan.browser.build-id':buildId,'io.sabalan.performance.source-commit':commit}),
      requiredEnvironment:Object.freeze({BACKEND_RUNTIME_ROLE:'erp-api',ERP_API_BUILD_ID:buildId,
        ERP_API_IMAGE:image,APP_COMMIT:commit,ERP_API_EDGE_IPV4:edgeAddress,ERP_API_WORKER_SHA256:priorWorker,
        SABALAN_DATABASE_TRANSPORT:'native-postgres-v1',BIOMETRIC_WORKSTATION_REGISTRY_DIR:registryTarget}),
      requiredMounts:recoveryApiMounts(plan),
    });
  } catch {
    throw new Error('ERP_API_CREATED_PLAN_UNPROVEN');
  }
}

// Inspection only. The Maintenance owner authenticates installation-staged
// and supplies its fleet digest and the complete [id, service, image, buildId]
// census. The drained Worker's identity is never a serving or launch grant.
export function verifyCreatedErpApiCarrier({row,binding,priorWorker,edgeAddress,registry,base,identities,stagedFleetSha256}) {
  try {
    const {Config:config,HostConfig:host,State:state,NetworkSettings:net}=row;
    const labels=config.Labels, env=envOf(row);
    const commit=labels['io.sabalan.performance.source-commit'];
    const {buildId,image}=binding;
    const plan=erpApiCarrierPlan({buildId,image,commit,workerSha256:priorWorker,edgeAddress});
    const {service}=plan;
    assert.ok(binding.slotId===plan.binding.slotId && binding.manifestSha256===plan.binding.manifestSha256);

    assert.ok(Array.isArray(identities) && digest.test(stagedFleetSha256));
    const ids=new Set(), services=new Set();
    for (const item of identities) {
      assert.ok(Array.isArray(item) && item.length===4);
      const [id,name,ref,build]=item;
      assert.ok(typeof id==='string' && digest.test(id) && !ids.has(id) && !services.has(name) &&
        typeof ref==='string' && /^sha256:[a-f0-9]{64}$/.test(ref) &&
        (name==='backend' ? build===null : name===erpApiService({buildId:build,slotId:erpApiSlot(build)})));
      ids.add(id);
      services.add(name);
    }
    const ordered=[...identities].sort(([a],[b])=>a<b?-1:a>b?1:0);
    assert.ok(services.has('backend') && sha(JSON.stringify(ordered))===stagedFleetSha256);
    const expected=ordered.find(item=>item[1]===service);
    assert.ok(expected && expected[0]===row.Id && expected[2]===image && expected[3]===buildId &&
      row.Image===image && row.Name==='/sabalanerp-'+service+'-1' &&
      labels['com.docker.compose.project']==='sabalanerp' && labels['com.docker.compose.service']===service &&
      labels['com.docker.compose.oneoff']==='False' && labels['io.sabalan.browser.build-id']===buildId);

    assert.ok(state.Status==='created' && state.Pid===0 && state.Running===false && state.Paused===false &&
      state.Restarting===false && state.Dead===false && state.OOMKilled===false && state.ExitCode===0 &&
      state.Error==='' && state.StartedAt==='0001-01-01T00:00:00Z' && state.FinishedAt===state.StartedAt &&
      row.RestartCount===0 && host.RestartPolicy.Name==='no' && host.RestartPolicy.MaximumRetryCount===0 &&
      host.AutoRemove===false && !host.PidMode && !host.Init && host.PublishAllPorts===false &&
      ['none',network].includes(host.NetworkMode) && Object.keys(net.Networks).every(name=>name===host.NetworkMode));
    for (const ports of [host.PortBindings,net.Ports]) if (ports!==null) assert.deepEqual(ports,{});

    assert.deepEqual(config.Cmd,createdApiCommand);
    if (config.Entrypoint!==null) assert.deepEqual(config.Entrypoint,['docker-entrypoint.sh']);
    assert.ok(env.BACKEND_RUNTIME_ROLE==='erp-api' && env.ERP_API_IMAGE===image && env.APP_COMMIT===commit &&
      env.ERP_API_BUILD_ID===buildId && env.ERP_API_EDGE_IPV4===edgeAddress && env.ERP_API_WORKER_SHA256===priorWorker &&
      env.SABALAN_DATABASE_TRANSPORT==='native-postgres-v1' &&
      !['SABALAN_DIRECT_TARGET','DEPLOYMENT_ACCOUNTING_GRANT_SHA256','DEPLOYMENT_LEASE_TOKEN'].some(key=>Object.hasOwn(env,key)) &&
      !row.Mounts.some(m=>m.Destination==='/run/sabalan-native-accounting.json'));
    verifyBiometricFleet(registry,base,[expected[0]],[row]);
    const source=volumeFor(row,false);
    for (const [target,path,writable] of createdApiBinds(plan,source)) {
      const mounts=row.Mounts.filter(m=>m.Destination===target);
      assert.ok(mounts.length===1 && mounts[0].Type==='bind' && mounts[0].Source===path && mounts[0].RW===writable);
    }
    return [expected[0],service,image,buildId];
  } catch {
    throw new Error('ERP_API_CREATED_CARRIER_UNPROVEN');
  }
}

export function verifyEphemeralApi({row,binding,workerSha256,edgeAddress,nonce}) {
  assert.match(nonce,digest);
  assert.equal(row.Config.Labels['io.sabalan.private-observation'],nonce);
  assert.equal(row.RestartCount,0);
  assert.ok(row.Mounts.every(m=>!m.RW || m.Destination===coordination+'/erp-api/'+sha(binding.buildId)));
  assert.equal(envOf(row).SMS_IR_API_URL,'http://127.0.0.1:9');
  assert.match(envOf(row).SMS_IR_API_KEY,/^disabled-[a-f0-9]{64}$/);
  return verifyCarrier({row,binding,workerSha256,edgeAddress},'no');
}

function verifyCarrier({row,binding,workerSha256,edgeAddress,blockedDeployment,recoveryScope,interrupted=false,rebinding=false,returnSource,qaPlanSha256},restart) {
  const {Config:config,HostConfig:host,State:state}=row;
  assertServingContext(row,qaPlanSha256!=null);
  const labels=config.Labels, env=envOf(row);
  const commit=labels['io.sabalan.performance.source-commit'];
  const buildId=binding.buildId;
  const plan=erpApiCarrierPlan({buildId,image:binding.image,commit,
    workerSha256:workerSha256 ?? (interrupted ? env.ERP_API_WORKER_SHA256 : undefined),edgeAddress});
  const {image,service}=plan;
  let maintenanceClosure;
  if (recoveryScope) {
    assert.ok(!interrupted && !rebinding && !returnSource && !qaPlanSha256 && restart==='unless-stopped' &&
      blockedDeployment && workerSha256===recoveryScope.workerSha256);
    maintenanceClosure=recoveredApiClosure(row,blockedDeployment,recoveryScope);
  }
  assert.ok(binding.slotId===plan.binding.slotId && binding.manifestSha256===plan.binding.manifestSha256
    && digest.test(row.Id) && row.Image===image && row.Name==='/sabalanerp-'+service+'-1'
    && labels['com.docker.compose.project']==='sabalanerp' && labels['com.docker.compose.service']===service
    && labels['com.docker.compose.oneoff']==='False' && labels['io.sabalan.browser.build-id']===buildId
    && env.BACKEND_RUNTIME_ROLE==='erp-api' && env.ERP_API_IMAGE===image && env.APP_COMMIT===commit
    && env.ERP_API_BUILD_ID===buildId && env.ERP_API_EDGE_IPV4===edgeAddress && digest.test(env.ERP_API_WORKER_SHA256)
    && !host.Privileged && !host.PidMode && !host.PublishAllPorts && !host.Init
    && !Object.keys(host.PortBindings??{}).length && !Object.values(row.NetworkSettings.Ports??{}).some(Boolean)
    && host.RestartPolicy.Name===restart && state.Running && state.Pid>1
    && Object.keys(row.NetworkSettings.Networks).join()===network
    && row.NetworkSettings.Networks[network].Aliases.includes(service)
    && (interrupted || rebinding || buildId===returnSource || (blockedDeployment ? maintenanceClosure || blockedApiHealth(row,blockedDeployment) : state.Health.Status==='healthy')),'ERP_API_CARRIER_CHANGED');
  assert.deepEqual(config.Cmd,['sh','scripts/with-backend-control-ownership.sh','sh','scripts/start-backend.sh']);
  const grants=row.Mounts.filter(m=>m.Destination===grantMount);
  assert.ok(grants.length===1 && !grants[0].RW && grants[0].Type==='bind' && grants[0].Source===plan.grants);
  if (qaPlanSha256!=null) {
    assert.match(qaPlanSha256,digest);
    assert.ok(env.ERP_API_QA_SHA256===qaPlanSha256 && !env.SABALAN_DATABASE_TRANSPORT);
  } else {
    assert.ok(env.ERP_API_QA_SHA256===undefined && env.SABALAN_DATABASE_TRANSPORT==='native-postgres-v1'
      && row.Mounts.some(m=>m.Destination==='/run/sabalan-postgres' && m.Source===m.Destination && !m.RW));
  }
  const slot = volumeFor(row,false)+'/erp-api/'+sha(buildId);
  assert.ok(row.Mounts.some(m=>m.Destination===coordination+'/erp-api/'+sha(buildId)
    && m.Type==='bind' && m.Source===slot && m.RW),'ERP_API_PRIVATE_SLOT_REQUIRED');
  const claim=JSON.parse(readClaim(slot+'/deployment-runtime-native.json'));
  verifyErpApiClaim({claim,plan,interrupted,rebinding});
  verifyGuardian(row,claim,slot);
  // --no-recreate and publication can both reuse a running container.
  // Only a pre-receipt image may keep the exact historical role-only probe.
  const test=config.Healthcheck?.Test;
  const retained = Array.isArray(test) && test.length===retainedMaintenanceTest.length &&
    retainedMaintenanceTest.every((v,i)=>test[i]===v);
  if (retained) assert.ok(image===predecessorImage && service===predecessorService &&
    commit==='0607764cfee13baed3ee7638acd966e5e711daaf' && restart==='no');
  if (retained || (Array.isArray(test) && test.length===legacyApiHealthTest.length && legacyApiHealthTest.every((v,i)=>test[i]===v))) {
    const files=fs.readdirSync('/proc/'+state.Pid+'/root/app/dist/services');
    verifyGuardian(row,claim,slot);
    assert.ok(!files.includes('realtimeTerminal.js') && !files.includes('realtimeReceiptStore.js'),
      'ERP_API_RECEIPT_PROBE_REQUIRED');
  } else assert.deepEqual(test,apiHealthTest,'ERP_API_RECEIPT_PROBE_REQUIRED');
  if (claim.phase==='ACTIVE' && env.ERP_API_WORKER_SHA256!==claim.workerSha256) {
    assert.deepEqual(JSON.parse(readClaim(plan.grants+'/'+claim.workerSha256+'.json')),
      {format:'sabalan-api-rebind/v1',workerSha256:claim.workerSha256,service,container:row.Id,image});
  }
  return {service,commit,slotId:binding.slotId,buildId,image,...(maintenanceClosure?{maintenanceClosure}:{})};
}

export function erpApiCompose({plan,backend,environment,qaPlanSha256}) {
  assert.deepEqual(plan,erpApiCarrierPlan(plan));
  assert.ok(Object.keys(environment).every(key=>/^(?:PERFORMANCE_(?:RELEASE|RUNTIME)_[A-Z_]+|DEPLOYMENT_(?:BACKEND_IMAGE|FRONTEND_IMAGE|RELEASE_ID)|APP_VERSION)$/.test(key))
    && environment.PERFORMANCE_RELEASE_COMMIT===plan.commit && environment.DEPLOYMENT_BACKEND_IMAGE===plan.image,
    'ERP_API_RELEASE_IDENTITY_REQUIRED');
  assertServingContext(backend,qaPlanSha256!=null);
  const registryMount=biometricApiMount(plan.image,qaPlanSha256!=null);
  const source=envOf(backend);
  assert.ok(!source.DEPLOYMENT_LEASE_TOKEN && !Object.keys(source).some(key=>/^(?:BACKEND_(?:ONLINE|NATIVE|CONTROL)|ERP_API_|LOCAL_NATIVE_)/.test(key)));
  const env={...source,...environment,APP_COMMIT:plan.commit,ERP_API_IMAGE:plan.image,
    ERP_API_BUILD_ID:plan.buildId,ERP_API_EDGE_IPV4:plan.edgeAddress,ERP_API_WORKER_SHA256:plan.workerSha256,
    BACKEND_RUNTIME_ROLE:'erp-api',...(qaPlanSha256?{ERP_API_QA_SHA256:qaPlanSha256}:{})};
  const volumes={}, mounts=[];
  for (const mount of backend.Mounts) {
    const target=mount.Destination;
    if (registryMount && target===registryMount.target) {
      mounts.push(registryMount);
      continue;
    }
    if (target==='/run/sabalan-runtime' || target==='/app/storage/recovery') continue;
    if (mount.Type==='volume') {
      assert.ok(/^sabalanerp_(?:backend_(?:uploads|storage_[a-z_]+)|recovery_coordination)$/.test(mount.Name)
        && /^\/app\/(?:storage\/[a-z-]+|uploads|recovery-coordination)$/.test(target));
      volumes[mount.Name]={external:true,name:mount.Name};
      mounts.push({type:'volume',source:mount.Name,target,read_only:target===coordination || !mount.RW,volume:{nocopy:true}});
    } else {
      assert.ok(mount.Type==='bind' && !mount.RW && (target==='/run/sabalan-postgres'
        || /^\/run\/deployment-secrets\/(?:system-recovery-owner-public.pem|partner-release-trust-public.der)$/.test(target)));
      mounts.push({type:'bind',source:mount.Source,target,read_only:true,bind:{create_host_path:false}});
    }
  }
  const directory='/erp-api/'+sha(plan.buildId);
  mounts.push({type:'bind',source:volumeFor(backend)+directory,target:coordination+directory,
    read_only:false,bind:{create_host_path:false}});
  mounts.push({type:'bind',source:plan.grants,target:grantMount,read_only:true,bind:{create_host_path:false}});
  return {name:'sabalanerp',networks:{app_network:{external:true,name:network}},volumes,services:{
    [plan.service]:{image:plan.image,pull_policy:'never',restart:'unless-stopped',stop_grace_period:'5m',
      group_add:backend.HostConfig.GroupAdd??[],networks:['app_network'],volumes:mounts,
      labels:{'io.sabalan.browser.build-id':plan.buildId},
      environment:Object.fromEntries(Object.entries(env).map(([k,v])=>[k,v.replaceAll('$',()=>'$$')])),
      healthcheck:{test:[...apiHealthTest],
        interval:'3s',timeout:'3s',retries:10}
    }
  }};
}

// No CLI. The protected caller retains release admission and performs its
// storage, lease, checkpoint, compatibility and publication checks separately.
export async function launchErpApiCarrier({plan,backend,docker,environment,assertOwnership,repository,envFile}) {
  await assertOwnership();
  assert.ok(process.platform==='linux' && process.getuid()===0);
  const {verifyProtectedErpTarget,protectedQaSelectorEnvironment}=await import('./protected-erp-target.mjs');
  const {qaPlanSha256}=verifyProtectedErpTarget(repository,envFile,protectedQaSelectorEnvironment(process.env));
  if (qaPlanSha256) {
    const {observeQaErpRuntime}=await import('./erp-edge-qa-runtime.mjs');
    assert.equal(observeQaErpRuntime(repository,envFile,{syntheticFixture:true}).backend.Id,backend.Id);
  } else {
    assert.ok(repository==='/opt/sabalanerp' && envFile===repository+'/deploy/.env.prod'
      && envOf(backend).SABALAN_DATABASE_TRANSPORT==='native-postgres-v1');
  }
  assert.equal(erpWorkerSha256(backend),plan.workerSha256);
  const compose = erpApiCompose({plan,backend,environment,qaPlanSha256});
  const [image] = JSON.parse(docker(['image','inspect',plan.image]));
  assert.equal(image.Id,plan.image);
  assertNoSmsMaintenanceContext(image.Config,[]);
  assert.equal(image.Config.Labels['io.sabalan.performance.source-commit'],plan.commit);
  assert.equal(image.Config.Labels['io.sabalan.performance.source-hash'],environment.PERFORMANCE_RELEASE_SOURCE_HASH);
  await assertOwnership();
  const slot=volumeFor(backend)+'/erp-api/'+sha(plan.buildId);
  for (const directory of [plan.grants,slot]) {
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const stat=fs.lstatSync(directory);
    assert.ok(stat.isDirectory() && stat.uid===0 && !(stat.mode & 0o077)
      && fs.realpathSync(directory)===directory);
  }
  const args=['compose','--project-directory',repository,'--env-file','/dev/null','-p','sabalanerp','-f','-'];
  await assertOwnership();
  assertServingContext(backend,qaPlanSha256!=null);
  docker([...args,'up','--detach','--no-deps','--no-build','--no-recreate','--pull','never','--wait',
    '--wait-timeout','35',plan.service],JSON.stringify(compose));
  await assertOwnership();
  const [row]=JSON.parse(docker(['inspect','--type=container','sabalanerp-'+plan.service+'-1']));
  const observed=envOf(row);
  assert.ok(Object.entries(compose.services[plan.service].environment).every(([key,value])=>
    observed[key]===value.replaceAll('$$',()=>'$')),'ERP_API_ENVIRONMENT_CHANGED');
  verifyErpApiCarrier({row,binding:{...plan.binding,buildId:plan.buildId},workerSha256:erpWorkerSha256(backend),
    edgeAddress:plan.edgeAddress,qaPlanSha256:qaPlanSha256??undefined});
  return row;
}

// This host retains an immutable terminal claim from the pre-exchange
// database. Account for it separately without treating it as a reader.
// Any other unpublished slot, changed bytes, live owner or mount is a hold.
export function verifyApiSlotInventory(slots,expected) {
  assert.equal(fs.realpathSync(slots),slots);
  const names=fs.readdirSync(slots).sort();
  const published=[...expected].sort();
  if (names.length===published.length) return assert.deepEqual(names,published);
  const id='b5b2dbc887b7ec407c363b94fe3df608cd7babc7b2a51bdc794ec1e55ab27d7f';
  assert.equal(slots,'/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/erp-api');
  assert.ok(!published.includes(id));
  assert.deepEqual(names,[...published,id].sort());
  const dir=slots+'/'+id, file=dir+'/deployment-runtime-native.json', lock=dir+'/deployment-runtime-control.lock';
  const inspect=()=>{
    assert.equal(fs.realpathSync(dir),dir);
    const d=fs.lstatSync(dir);
    assert.ok(d.isDirectory() && d.uid===0 && (d.mode&0o7777)===0o700);
    assert.deepEqual(fs.readdirSync(dir).sort(),['deployment-runtime-control.lock','deployment-runtime-native.json']);
    const [f,l]=[file,lock].map(p=>fs.lstatSync(p));
    assert.ok([f,l].every(item=>item.uid===0 && item.isFile() && item.nlink===1 && (item.mode&0o7777)===0o600));
    assert.equal(l.size,0);
    assert.equal(f.size,1061);
    const raw=fs.readFileSync(file);
    assert.equal(sha(raw),'723a5c7b182364a957296b7f034149722012d07b461e3a1945835a1025b069c4');
    const claim=JSON.parse(raw);
    assert.ok(claim.role==='erp-api' && claim.phase==='QUIESCENT' && claim.nativeReaped===true &&
      claim.databaseQuiet===true && claim.nativeStatus===0 && sha(claim.buildId)===id &&
      claim.lock.device===String(l.dev) && claim.lock.inode===String(l.ino));
    const worker=JSON.parse(fs.readFileSync(path.dirname(slots)+'/deployment-runtime-native.json'));
    assert.ok(worker.role==='standalone' && worker.clusterIdentifier===claim.clusterIdentifier &&
      worker.initialDatabase.name==='sabalanerp' && /^[1-9][0-9]*$/.test(worker.initialDatabase.oid) &&
      worker.initialDatabase.oid!==claim.initialDatabase.oid);
    return claim;
  };
  const old=inspect();
  const run=(command,args)=>execFileSync(command,args,{cwd:'/',timeout:5000,encoding:'utf8',
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:['ignore','pipe','ignore'],maxBuffer:4*1024*1024});
  const docker=args=>run('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args]);
  const ids=()=>docker(['ps','-aq','--no-trunc']).trim().split(/\s+/).sort();
  const before=ids();
  assert.ok(before.length && before.every(v=>digest.test(v)));
  const bindings=docker(['inspect','--type=container','--format',
    '{{json .Mounts}} {{json (index .Config.Labels "com.docker.compose.service")}}',...before]);
  assert.ok(!bindings.includes(id) && !bindings.includes('backend-api-'+id.slice(0,48)));
  assert.deepEqual(ids(),before);
  run('/usr/bin/flock',['--exclusive','--nonblock',lock,'/usr/bin/true']);
  for (const pid of fs.readdirSync('/proc').filter(v=>/^\d+$/.test(v))) {
    try { assert.notEqual(fs.readlinkSync('/proc/'+pid+'/ns/pid'),old.guardian.pidNamespace); }
    catch (error) { if (error.code!=='ENOENT') throw error; }
  }
  assert.deepEqual(inspect(),old);
  assert.deepEqual(fs.readdirSync(slots).sort(),names);
}
